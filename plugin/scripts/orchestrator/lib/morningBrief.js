// =============================================================
// morningBrief.js: the morning brief, `ravenseat since --brief` and the one-time brief on the owner's return (BRIEF-1).
//
// Why: after a night away the owner wants one short, phone-friendly summary: what the queue did, whether it stopped and
// why, and what waits on them. `ravenseat since` has the window and the events, but it is too long for a phone and has
// no machine load, stop cause or suggestions. This is plain code on lib/awaySummary.js (no model, no new summary
// engine), so the terminal, the board and Claude show the same numbers.
//
// THE LINES (briefLines, at most MAX_LINES, no wide tables). A line whose data is not logged is left out (Stops
// says "not known"), never guessed:
//   heading      "Morning brief (since HH:MM, X h Y min)"
//   Work         done (rate per hour), done without a fix round, running, in review (queue.json)
//   Cost         spend and per merge (session rows); the 7-day quota before -> after only from logged session rows
//   Machine      mean and lowest free RAM, memory throttles (load rows), median quick gate time (gate rows)
//   Stops        each stretch of 30 min or more with no agent, review, merge or gate run (findStops), with its start,
//                length and cause; "none, ran X h Y min"; or "not known" when the window has no run at all
//   Waiting      counts by kind -> `ravenseat decide` (never the list)
//   Issues       "You have N new issues on GitHub: ravenseat issues review" while a source is on and the store has new
//                ones (issuesLine); information, never counted as waiting
//   Unpushed     the count only. NEVER a push suggestion or question (owner rule: push only on the owner's own word).
//   New version  "ravenseat X is out (you have Y)" while a newer one is known and not hidden (updateNews, UPDATE-TELL-1)
//   Suggestions  at most 3, from fixed rules (suggestions), each with the exact command; left out when empty. Nothing
//                runs without the owner's answer.
//
// THE RETURN (autoBriefStep): on the first owner message after 4 hours (AUTO_BRIEF_HOURS) without one, the hook
// (hook-context.mjs) adds the brief as context once; the last owner message time is <dataFolder>/owner-active.json
// and the seen mark moves to now, so the brief is shown once. Always on, no setting (the settings registry is at its cap).
//
// Tested in lib/__tests__/morningBrief.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const H = 3_600_000;
const MIN = 60_000;
/** The brief never has more lines than this. */
const MAX_LINES = 14;
/** An idle stretch at least this long is a stop. */
const STOP_MIN_MS = 30 * MIN;
/** The stop lines listed under "Stops": the longest, in time order (the rest is counted). */
const MAX_STOPS = 3;
/** At most this many suggestions. */
const MAX_SUGGESTIONS = 3;
/** The questions named under a stop (the rest is counted). */
const MAX_IDS = 3;
/** The stop causes that need no facts from the queue, in the owner's words. */
const CAUSES = Object.freeze({
  'queue-idle': 'nothing left to start',
  'dialog-wait': 'a dialog waited for your click',
  sleep: 'the computer slept',
  'auto-parked': 'a task was parked',
  'base-red': 'the base branch was red',
  'merge-gate-red': 'a merge gate was red',
  pause: 'the queue was paused',
});
/** The rows that show a run at their time (a gate row also for its length), besides the agents' start and done rows. */
const RUN_EVENTS = new Set(['start', 'done', 'launched', 'gate', 'baseGate', 'mergeConflict']);
/** A cloud session has no agent rows: these open and close its run. */
const CLOUD_EVENTS = Object.freeze({ 'cloud-start': 'start', 'cloud-done': 'done', 'cloud-aborted': 'done' });
/** How near a stop's start a row must be to explain it. */
const CAUSE_NEAR_MS = 15 * MIN;
/** The suggestion thresholds (fixed rules, BRIEF-1). */
const MORE_SLOTS_RAM_P10 = 30;
const FEWER_SLOTS_THROTTLES = 3;
const FEWER_SLOTS_RAM_MIN = 15;
const RED_REPEATS = 3;
/** The auto brief defaults: on, after 4 hours without an owner message. */
const AUTO_BRIEF_HOURS = 4;
/** The last owner message time, in the data folder. */
const ACTIVE_FILE = 'owner-active.json';
/** The context line before the brief. */
const AUTO_BRIEF_LEAD = 'Morning brief (the owner is back after a while away): show this brief to the owner as it is, first, before anything else.';

const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const pad2 = (n) => String(n).padStart(2, '0');

/** HH:MM in local time. */
function clock(ms) {
  const d = new Date(ms);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** "9 h 30 min", "45 min". */
function spanText(ms) {
  const min = Math.max(0, Math.round(ms / MIN));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** "40 s", "4 min". */
function secondsText(s) {
  return s < 90 ? `${Math.round(s)} s` : `${Math.round(s / 60)} min`;
}

function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  if (!s.length) return null;
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** The p-th percentile (0..1, nearest rank from below). */
function percentile(xs, p) {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(p * (s.length - 1))] : null;
}

/** An ISO time in ms, or null. */
const msOf = (iso) => {
  const t = Date.parse(iso ?? '');
  return Number.isFinite(t) ? t : null;
};

/** The time of a row in ms, or null. */
const timeOf = (r) => msOf(r?.time);

/** Did this task run a fix round (lib/eventStatistics.js fixList counts the same `resumed` entries)? */
const hadFixRound = (o) => (Array.isArray(o?.resumed) ? o.resumed : []).some((r) => r?.reason === 'fix');

/**
 * Done rows for the agents that were cut off: a start row, no done row, and a task attempt the queue closed. The close
 * comes when somebody finds the agent gone, so it is never too early. An agent the queue does not know (a reviewer, a
 * helper) or one that wrote a row after the close gets none: it may still work.
 */
function cutOffRows(rows, queue) {
  const open = new Set();
  const last = new Map(); // agent_id -> the time of its last row of any kind
  for (const r of rows) {
    if (!r.agent_id) continue;
    last.set(r.agent_id, timeOf(r));
    if (r.event === 'start') open.add(r.agent_id);
    else if (r.event === 'done') open.delete(r.agent_id);
  }
  const out = [];
  for (const a of (Array.isArray(queue?.tasks) ? queue.tasks : []).flatMap((o) => (Array.isArray(o?.attempts) ? o.attempts : []))) {
    const id = a?.session_id; // the agent's id
    const ended = msOf(a?.ended);
    if (ended != null && open.has(id) && ended >= last.get(id)) out.push({ time: a.ended, event: 'done', agent_id: id });
  }
  return out;
}

/**
 * The rows that show a run (and the sleep rows), for lib/timeGaps.js findGaps. `rows` is sorted by time. Three agent rows
 * would hide a stop or make one up, so they are changed here:
 *   - an unnamed helper of the client has only an end, with no length: left out,
 *   - a killed agent's done row is written when somebody finds it: it ended at its start plus its length,
 *   - an agent woken again has no new start row: its run is the active time since its last end.
 */
function runRows(rows) {
  const started = new Map();
  for (const r of rows) if (r.event === 'start' && r.agent_id && !started.has(r.agent_id)) started.set(r.agent_id, timeOf(r));
  const active = new Map(); // agent_id -> active_s at its last end, until it starts again
  const out = [];
  for (const r of rows) {
    const id = r.agent_id;
    if (r.event === 'sleep') out.push(r);
    else if (r.track && Object.hasOwn(CLOUD_EVENTS, String(r.event))) out.push({ time: r.time, event: CLOUD_EVENTS[r.event], agent_id: `cloud ${r.track}` });
    else if (!RUN_EVENTS.has(r.event)) continue;
    else if (!id || (r.event !== 'start' && r.event !== 'done')) out.push({ time: r.time, event: r.event, duration_s: r.duration_s });
    else if (r.event === 'start') {
      active.delete(id);
      out.push(r);
    } else {
      const length = num(r.duration_s);
      if (!r.agent_type && !started.has(id) && !length) continue;
      const before = active.get(id) ?? null;
      const now = num(r.active_s);
      active.set(id, now);
      if (r.killed === true && started.has(id) && length != null)
        out.push({ ...r, time: new Date(Math.min(timeOf(r), started.get(id) + length * 1000)).toISOString() });
      else if (before != null && now != null) out.push({ time: r.time, event: 'run', duration_s: Math.max(0, now - before) });
      else out.push(r);
    }
  }
  return out;
}

/**
 * The stops in the window: each stretch of at least 30 min in which nothing ran, worked out from the runs themselves (no
 * row has to be written when a stop begins). Null when no run touches the window: then nothing is known. An agent
 * without an end counts as running until the queue closed its attempt (cutOffRows), else for at most 12 h, so a reviewer
 * or helper that died unseen can still hide a stop.
 * @returns {{ start: number, ms: number, cause: string }[] | null}
 */
function findStops(rows, from, to, queue = null) {
  const list = rows.filter((r) => r && typeof r === 'object' && timeOf(r) != null).sort((a, b) => timeOf(a) - timeOf(b));
  // findGaps knows nothing before its first row and after its last one: a mark on each side of the window opens it.
  const mark = (ms) => ({ time: new Date(ms).toISOString(), event: 'mark' });
  const gaps = require('./timeGaps.js').findGaps([...runRows(list), ...cutOffRows(list, queue), mark(from - H), mark(to + H)]);
  if (gaps.some((g) => g.from <= from && g.to >= to)) return null;
  return gaps
    .map((g) => ({ start: Math.max(g.from, from), end: Math.min(g.to, to) }))
    .filter((x) => x.end - x.start >= STOP_MIN_MS)
    .map((x) => ({ start: x.start, ms: x.end - x.start, cause: stopCause(x, list, queue) }));
}

/** Does [from, to] (ms) cover at least half of the stop? Less than that does not explain it. */
const covers = (stop, from, to) => from != null && to != null && Math.min(to, stop.end) - Math.max(from, stop.start) >= (stop.end - stop.start) / 2;

/**
 * The open work during a stop, from the queue as it is now with its times: `ids`, the open questions that held a task,
 * and `free`, how many tasks nothing held: no question, no block, no unfinished task before it, no file a task that
 * waits on the owner has.
 */
function workDuring(stop, queue) {
  const L = require('./queueLogic.js');
  const list = (x) => (Array.isArray(x) ? x : []);
  const all = list(queue?.tasks).filter((o) => o && typeof o === 'object');
  const ended = (o) => o.status === 'cancelled' || (o.status === 'done' && (msOf(o.done) ?? 0) <= stop.start);
  const tasks = all.filter((o) => o.external !== true && o.status !== 'proposed' && !ended(o) && (msOf(o.added_at ?? o.started) ?? 0) <= stop.start);
  const blocked = (o) => list(o.blocks).filter((b) => covers(stop, msOf(b?.from), b?.to ? msOf(b.to) : Infinity));
  const open = (id) => {
    const answer = queue?.resolutions?.[id];
    const answered = Boolean(answer) || list(queue?.resolved).includes(id);
    if (!answered && L.questionHidden(queue, id)) return false;
    const asked = msOf(queue?.question?.[id]?.added_at);
    return covers(stop, asked ?? (answered ? null : -Infinity), answered ? msOf(answer?.time) : Infinity);
  };
  const held = new Map(); // the task -> the questions it waited on
  for (const o of tasks) {
    const asks = [...list(o.waiting_on), ...list(o.merge_waiting_on), ...blocked(o).flatMap((b) => (b.code === 'owner-question' ? list(b.registered) : []))];
    const ids = asks.filter((id) => open(id));
    if (ids.length) held.set(o, ids);
  }
  const files = new Set([...held.keys()].flatMap((o) => list(o.owned_files)));
  const before = new Map(tasks.map((o) => [o.id, o]));
  const free = tasks.filter(
    (o) => !held.has(o) && !blocked(o).length && !list(o.depends_on).some((id) => before.has(id)) && !list(o.owned_files).some((f) => files.has(f)),
  ).length;
  return { ids: [...new Set([...held.values()].flat())], free };
}

/**
 * The cause of a stop in plain words. A dialog or a sleep over most of it comes first, then "waiting on you" when the
 * owner's answers held all the work that was left, then what the rows near its start tell (an auto-park, a red base, a
 * red merge gate, a pause), then the open work itself.
 */
function stopCause(stop, list, queue) {
  const near = (r) => Math.abs(timeOf(r) - stop.start) <= CAUSE_NEAR_MS;
  if (list.some((r) => r.event === 'dialog-wait' && r.who !== 'agent' && covers(stop, msOf(r.start), msOf(r.end ?? r.time)))) return CAUSES['dialog-wait'];
  if (list.some((r) => r.event === 'sleep' && covers(stop, msOf(r.from), msOf(r.to)))) return CAUSES.sleep;
  const { ids, free } = workDuring(stop, queue);
  const you = `waiting on you: ${ids.slice(0, MAX_IDS).join(', ')}${ids.length > MAX_IDS ? ` +${ids.length - MAX_IDS}` : ''}`;
  if (ids.length && !free) return you;
  if (list.some((r) => r.event === 'auto-parked' && near(r))) return CAUSES['auto-parked'];
  const base = list.filter((r) => r.event === 'baseGate' && timeOf(r) <= stop.start).pop();
  if (base?.ok === false) return CAUSES['base-red'];
  const mergeRed = (r) => r.event === 'merge-gate-red' || (r.event === 'gate' && r.ok === false && ['merge', 'batch', 'full'].includes(r.kind));
  if (list.some((r) => mergeRed(r) && near(r))) return CAUSES['merge-gate-red'];
  if (list.some((r) => (r.event === 'pause' || (r.event === 'setting-changed' && /pause/i.test(String(r.key ?? r.setting ?? '')))) && near(r))) return CAUSES.pause;
  if (!free) return CAUSES['queue-idle'];
  const left = `${free} open task${free === 1 ? '' : 's'} nobody picked up`;
  return ids.length ? `${you} (and ${left})` : left;
}

/** The red gate commands in the window and how often each was red, most first. */
function redGates(rows) {
  const n = new Map();
  for (const r of rows) {
    if (r?.event !== 'gate' || r.ok !== false) continue;
    for (const c of Array.isArray(r.failed) ? r.failed : []) n.set(String(c), (n.get(String(c)) ?? 0) + 1);
  }
  return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

/**
 * The facts behind the brief, from the queue, the time log rows and awaySummary's result. Each part is null when its
 * data is not logged in the window (stops: when no run touches it).
 * @param {{ queue: object, rows: object[], summary: object, from: number, to: number, groups?: object[]|null,
 *   waiting?: number|null, unpushed?: number|null, issues?: string|null, update?: string|null }} o
 */
function briefFacts({ queue, rows, summary, from, to, groups = null, waiting = null, unpushed = null, issues = null, update = null }) {
  const tasks = (Array.isArray(queue?.tasks) ? queue.tasks : []).filter((o) => o && typeof o === 'object' && o.external !== true);
  const all = (Array.isArray(rows) ? rows : []).filter((r) => r && typeof r === 'object');
  const win = all.filter((r) => {
    const t = timeOf(r);
    return t != null && t >= from && t <= to;
  });
  const hours = Math.max((to - from) / H, 1 / 60);
  const inWindow = (iso) => {
    const t = Date.parse(iso ?? '');
    return Number.isFinite(t) && t >= from && t <= to;
  };
  const doneTasks = tasks.filter((o) => o.status === 'done' && inWindow(o.done));
  const done = num(summary?.counts?.merged) ?? doneTasks.length;
  const work = {
    done,
    rate: Math.round((done / hours) * 10) / 10,
    clean: doneTasks.filter((o) => !hadFixRound(o)).length,
    running: tasks.filter((o) => o.status === 'running' || o.status === 'picked').length,
    review: tasks.filter((o) => o.status === 'review').length,
  };

  const spend = num(summary?.counts?.spend_usd);
  const quotaRows = win.filter((r) => r.event === 'session' && num(r.seven_day_pct) != null).sort((a, b) => timeOf(a) - timeOf(b));
  const quota = quotaRows.length >= 2 ? { before: quotaRows[0].seven_day_pct, after: quotaRows[quotaRows.length - 1].seven_day_pct } : null;
  const cost = spend == null && !quota ? null : { spend, perMerge: spend != null && done ? spend / done : null, quota };

  const loads = win.filter((r) => r.event === 'load');
  const ram = loads.map((r) => num(r.free_memory_pct)).filter((x) => x != null);
  const quick = win.filter((r) => r.event === 'gate' && r.kind === 'quick').map((r) => num(r.duration_s)).filter((x) => x != null && x > 0);
  const machine =
    ram.length || quick.length
      ? {
          ramMean: ram.length ? Math.round(ram.reduce((s, x) => s + x, 0) / ram.length) : null,
          ramMin: ram.length ? Math.round(Math.min(...ram)) : null,
          ramP10: ram.length ? percentile(ram, 0.1) : null,
          throttles: loads.length ? loads.filter((r) => r.limited_by === 'memory' || r.stopped === true).length : null,
          quickMedianS: quick.length ? median(quick) : null,
        }
      : null;

  const found = findStops(all, from, to, queue);
  const stops = found && { stops: found, ranMs: to - from - found.reduce((s, x) => s + x.ms, 0) };

  const kinds = [];
  for (const g of Array.isArray(groups) ? groups : []) {
    const n = (g.items ?? []).filter((i) => i.id !== 'push').length; // the held push is the Unpushed line
    if (n) kinds.push({ key: g.key, n });
  }
  const waitingN = kinds.length ? kinds.reduce((s, k) => s + k.n, 0) : num(waiting);

  const L = require('./queueLogic.js');
  const maxConcurrent = num(queue?.limits?.maxConcurrent) ?? num(L.DEFAULT_LIMITS?.maxConcurrent) ?? 5;
  const ready = tasks.filter((o) => o.status === 'waiting' && !L.openBlockOf(o)).length;
  const issuesText = typeof issues === 'string' && issues.trim() ? issues.trim() : null;
  return { from, to, work, cost, machine, stops, waiting: waitingN, kinds, issues: issuesText, update: update || null, unpushed: num(unpushed), maxConcurrent, ready, red: redGates(win) };
}

/** The kind labels for the waiting counts (awaySummary.DIGEST_GROUPS keys). */
const KIND_LABEL = Object.freeze({ decide: 'to decide', do: 'to do yourself', release: 'before release', batch: 'to batch', ops: 'operations' });

/**
 * The suggestions (fixed rules, at most 3, each with its exact command). Nothing runs without the owner's answer, and
 * none is ever about a push.
 */
function suggestions(f, { cli = 'ravenseat' } = {}) {
  const out = [];
  const m = f.machine;
  if (m && m.ramP10 != null && m.ramP10 >= MORE_SLOTS_RAM_P10 && m.throttles === 0 && f.ready >= f.maxConcurrent + 2)
    out.push(`More slots (RAM p10 ${Math.round(m.ramP10)} %, ${f.ready} ready): ${cli} limit maxConcurrent ${f.maxConcurrent + 1}`);
  if (m && ((m.throttles ?? 0) >= FEWER_SLOTS_THROTTLES || (m.ramMin != null && m.ramMin < FEWER_SLOTS_RAM_MIN)) && f.maxConcurrent > 1)
    out.push(`Fewer slots (${m.throttles ?? 0} throttles, RAM min ${m.ramMin ?? '?'} %): ${cli} limit maxConcurrent ${f.maxConcurrent - 1}`);
  for (const [name, n] of f.red) {
    if (n < RED_REPEATS || out.length >= MAX_SUGGESTIONS) break;
    out.push(`${name} red ${n} times, take a look: ${cli} gates --health`);
  }
  return out.slice(0, MAX_SUGGESTIONS);
}

/** The brief as text lines (at most MAX_LINES). */
function briefLines(f, { cli = 'ravenseat' } = {}) {
  const lines = [`Morning brief (since ${clock(f.from)}, ${spanText(f.to - f.from)})`];
  const w = f.work;
  lines.push(`Work: ${w.done} done (${w.rate}/h), ${w.clean} without a fix round, ${w.running} running, ${w.review} in review`);
  if (f.cost) {
    const parts = [];
    if (f.cost.spend != null) parts.push(`$${f.cost.spend.toFixed(2)}`);
    if (f.cost.perMerge != null) parts.push(`$${f.cost.perMerge.toFixed(2)} per merge`);
    if (f.cost.quota) parts.push(`7-day quota ${Math.round(f.cost.quota.before)} % -> ${Math.round(f.cost.quota.after)} %`);
    lines.push(`Cost: ${parts.join(', ')}`);
  }
  if (f.machine) {
    const m = f.machine;
    const parts = [];
    if (m.ramMean != null) parts.push(`free RAM mean ${m.ramMean} %, low ${m.ramMin} %`);
    if (m.throttles != null) parts.push(`${m.throttles} memory throttle${m.throttles === 1 ? '' : 's'}`);
    if (m.quickMedianS != null) parts.push(`quick gate median ${secondsText(m.quickMedianS)}`);
    lines.push(`Machine: ${parts.join(', ')}`);
  }
  if (!f.stops) lines.push(`Stops: not known, the log has no run in these ${spanText(f.to - f.from)}`);
  else {
    const s = f.stops.stops;
    if (!s.length) lines.push(`Stops: none, ran ${spanText(f.stops.ranMs)}`);
    else {
      lines.push(`Stops: ${s.length} over 30 min, ran ${spanText(f.stops.ranMs)}`);
      const shown = new Set([...s].sort((a, b) => b.ms - a.ms).slice(0, MAX_STOPS));
      for (const x of s.filter((y) => shown.has(y))) lines.push(`  ${clock(x.start)} ${spanText(x.ms)}, ${x.cause}`);
      if (s.length > MAX_STOPS) lines[lines.length - 1] += ` (+${s.length - MAX_STOPS} more)`;
    }
  }
  if (f.waiting != null) {
    const by = f.kinds.length ? ` (${f.kinds.map((k) => `${k.n} ${KIND_LABEL[k.key] ?? k.key}`).join(', ')})` : '';
    lines.push(f.waiting ? `Waiting on you: ${f.waiting}${by} -> ${cli} decide` : 'Waiting on you: nothing');
  }
  // ISSUES-POLL-2: the new GitHub issues, information next to Waiting on you (never counted in it).
  if (f.issues) lines.push(f.issues);
  if (f.unpushed != null && f.unpushed > 0) lines.push(`Unpushed: ${f.unpushed} commit${f.unpushed === 1 ? '' : 's'}`);
  if (f.update) lines.push(f.update);
  const sug = suggestions(f, { cli });
  if (sug.length) lines.push('Suggestions (nothing runs without your answer):', ...sug.map((x) => `  ${x}`));
  return lines.slice(0, MAX_LINES);
}

/** The brief in one call: briefFacts, then briefLines. */
function morningBrief(o, { cli = 'ravenseat' } = {}) {
  return briefLines(briefFacts(o), { cli });
}

// ---- The waiting groups without the CLI (for the hook) --------------------------------------------------------------

/** What waits on the owner, grouped (awaySummary.digestGroups) from the queue alone; null on any error. */
function waitingGroups(queue, now = Date.now()) {
  try {
    let shown = queue;
    try {
      const fe = require('./queueLogic.js').focusWithoutDone(queue, now);
      if (fe.focus) shown = { ...queue, focus: fe.focus };
    } catch {
      shown = queue; // the focus evaluation failed: the queue as it is (as decide does)
    }
    const inbox = require('./queueBoard.js').inboxOnly(shown, { now });
    const items = require('./queueDecisions.js').decisions(inbox);
    const kinds = {};
    for (const [id, q] of Object.entries(queue?.question ?? {})) if (q?.kind) kinds[id] = String(q.kind);
    return require('./awaySummary.js').digestGroups({ items, kinds });
  } catch {
    return null;
  }
}

/**
 * "You have N new issues ...: <cli> issues review" from the store the timer wrote (lib/issueStore.js), or null. No source
 * on: null without reading a file. Nothing is fetched here. Information only: never an owner question. Null on any error.
 * root: the project, where the plugins are; without it only GitHub counts.
 * @param {{ config: object, folder: string, root?: string | null, cli?: string }} o
 */
function issuesLine({ config, folder, root = null, cli = 'ravenseat' }) {
  try {
    const IS = require('./issueSources.js');
    const ST = require('./issueStore.js');
    const plugins = root ? IS.sourcePlugins({ config, root }) : [];
    if (!plugins.length && !require('./githubIssues.js').pollSetup(config).enabled) return null;
    const store = ST.readStore(folder);
    return ST.countLine(store, IS.sourcesOn({ config, store, plugins }).map((s) => s.id), cli);
  } catch {
    return null; // error-ignored: a store that cannot be read gives no line
  }
}

/**
 * UPDATE-TELL-1: the brief's line about a newer Ravenseat (lib/queueUpdate.js briefNotice), from the cache in `folder` and
 * never the network: { line, told }. line is null when there is nothing to say or on any error. Call told() once the
 * brief is shown: it counts as one of the pulse's two times a day.
 * @param {{ config: object, folder: string, here?: string, mainTree: string, cli?: string, env?: object }} o
 *   here: the scripts/orchestrator/ folder that runs (tests pass their own)
 */
function updateNews({ config, folder, here = path.resolve(__dirname, '..'), mainTree, cli = 'ravenseat', env = process.env }) {
  try {
    const U = require('./queueUpdate.js');
    const cacheFile = path.join(folder, 'update-check.json');
    const installed = require('./pluginInstall.js').installedCopy(here, mainTree).version;
    const { line, version } = U.briefNotice({ config, env, fs, cacheFile, installed, cli });
    return { line, told: () => (line ? U.markTold(fs, cacheFile, version) : false) };
  } catch {
    return { line: null, told: () => false }; // error-ignored: the brief goes on without the line
  }
}

// ---- The return (the hook) ------------------------------------------------------------------------------------------

/** The last owner message time in ms, or null. */
function readActive(folder) {
  try {
    const t = Date.parse(JSON.parse(fs.readFileSync(path.join(folder, ACTIVE_FILE), 'utf8'))?.at ?? '');
    return Number.isFinite(t) ? t : null;
  } catch {
    return null;
  }
}

function writeActive(folder, now) {
  try {
    require('./store/fileBackend.js').writeText(path.join(folder, ACTIVE_FILE), `${JSON.stringify({ at: new Date(now).toISOString() })}\n`, { mkdir: false });
    return true;
  } catch {
    return false; // error-ignored: the brief may come once more, never blocks
  }
}

/**
 * One owner message: the brief context text when this is the first owner message after AUTO_BRIEF_HOURS without one,
 * otherwise null. Records the message time; when the brief is given the seen mark moves to now, so it is shown once.
 * `owner` is false for a track session, a system message or a loop prompt: then nothing is read or written.
 * `build(from)` returns the brief lines for a window starting at `from` (ms). Always on: no setting (the settings
 * registry is at its cap).
 * @param {{ folder: string, now?: number, owner: boolean, build: (from: number) => string[] }} o
 */
function autoBriefStep({ folder, now = Date.now(), owner, build }) {
  try {
    if (!owner) return null;
    const last = readActive(folder);
    writeActive(folder, now);
    if (last == null || last > now || now - last < AUTO_BRIEF_HOURS * H) return null;
    const lines = build(last);
    if (!Array.isArray(lines) || !lines.length) return null;
    require('./seenMark.js').writeSeen(folder, { by: 'cli', now });
    return [AUTO_BRIEF_LEAD, ...lines].join('\n');
  } catch {
    return null; // error-ignored: advice only, the hook fails open
  }
}

module.exports = {
  MAX_LINES,
  CAUSES,
  ACTIVE_FILE,
  AUTO_BRIEF_LEAD,
  findStops,
  briefFacts,
  briefLines,
  suggestions,
  morningBrief,
  waitingGroups,
  issuesLine,
  updateNews,
  AUTO_BRIEF_HOURS,
  autoBriefStep,
};
