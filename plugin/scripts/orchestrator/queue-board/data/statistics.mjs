// =============================================================
// queue-board/data/statistics.mjs: the time log and what is computed from it (server only, never served).
//
// The time log rows (read again only when the log or its archives change), the Statistics tab (statistics(): the
// figures, the reworked sections, blockers, guard decisions, forecast and flow), the usage for the quota, a card's
// History (/api/task), the Timeline (scheduleData, scheduleCaps, planEffectOf for a drop's preview) and "Since you
// left" (sinceData).
//
// Moved out of queue-board.mjs unchanged (SPLIT-1b). statisticsData(ctx) builds the functions once; the caches live in its
// closure and resetStatistics() puts them back to their start values (demo mode). The live paths and ctx.demoOn are
// getters on ctx; the git reads and the state are reached through ctx.
//
// Used by: queue-board.mjs (builds ctx), queue-board/api/ (views.mjs, tasks.mjs, settings.mjs) and queue-board/data/
// (state.mjs: usage, statistics, boardForecast).
// Tested in: lib/__tests__/boardUiStats.test.ts, queueBoardState.test.ts, queueBoardTimelineDrag.test.ts and the
// other tests that start the board server.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const require = createRequire(import.meta.url);
const T = require('../../lib/queueBoard.js');
const L = require('../../lib/queueLogic.js');
const S = require('../../lib/queueStatistics.js');
const TG = require('../../lib/timeGaps.js');
const SX = require('../../lib/statisticsSections.js');
const FL = require('../../lib/findingLog.js');
const RL = require('../../lib/rateLimits.js');
const TK = require('../../lib/timeCost.js');
const ER = require('../../lib/eventRows.js');
const GL = require('../../lib/guardLog.js');
const ES = require('../../lib/eventStatistics.js');
const P = require('../../lib/queuePlan.js');
const KK = require('../../lib/queueConfig.js');
const KAP = require('../../lib/queueCapacity.js');
const DOOR = require('../../lib/doorShow.js');
const { orNull } = require('../../lib/smallHelpers.js');
// A missing queue.json reads as an empty queue on the board; a broken one throws (lib/stateFile.js readQueueOrEmpty).
const SF = require('../../lib/stateFile.js');
const FC = require('../../lib/queueForecast.js');
const DEC = require('../../lib/queueDecisions.js');
const TA = require('../../lib/timeLogArchive.js');
const QARCH = require('../../lib/queueArchive.js');
const AWAY = require('../../lib/awaySummary.js');
const SEEN = require('../../lib/seenMark.js');
const HIST = require('../../lib/taskHistory.js');
const QT = require('../../lib/queueTimeline.js');
const SCHED = require('../../lib/queueSchedule.js');
const UNC = require('../../lib/scheduleUncertainty.js');
const LOADS = require('../../lib/loadSlots.js');
const DN = require('../../lib/dialogNights.js');
const AL = require('../../lib/autonomyLog.js');
const DR = require('../../lib/decisionRows.js');

// ---- STATS-INSTANT-1: the Statistics view in parts ---------------------------------------------------------------
/** The parts of GET /api/statistics?part=: the tiles and Needs attention, then one per tab (board/statistics.js STAT_TABS). */
export const STAT_PARTS = Object.freeze(['summary', 'cost', 'flow', 'quality', 'machine']);
/** The builder's steps in the order they run (statisticsData STAT_STEP; in the worker thread since STATS-INSTANT-2). */
export const STAT_STEPS = Object.freeze(['core', 'sections', 'flow']);
/** The steps each part reads: a part is answered as soon as these have run. */
export const STAT_PART_NEEDS = Object.freeze({
  summary: Object.freeze(['core', 'sections', 'flow']),
  cost: Object.freeze(['core', 'sections']),
  flow: Object.freeze(['core', 'sections']),
  quality: Object.freeze(['core', 'sections', 'flow']),
  machine: Object.freeze(['core', 'sections']),
});
/**
 * The least time between two background builds of one window while the last answer is served (ms). The figures cover
 * 7 to 28 days, so half a minute is never seen; a busy queue that changes its inputs every second no longer rebuilds
 * (seconds of server time) on every poll.
 */
export const STAT_REFRESH_GAP_MS = 30_000;
/**
 * How long a failed build holds for the same inputs (ms). A short file lock (EBUSY while another program has the file)
 * leaves the inputs as they were, so without an end the view stayed failed until the next write. A build that fails for
 * good (a queue.json that does not parse) is then tried again at most this often.
 */
export const STAT_FAIL_TTL_MS = 10_000;

/**
 * An error as the page may show it: its code, else the first line of its message with every absolute path cut to its
 * last part, so no local folder or user name is sent with each poll. The whole text stays in the board's own output.
 */
export function pageError(e) {
  if (e?.code != null) return String(e.code);
  const line = String(e?.message ?? e ?? '').split(/\r?\n/)[0];
  return (
    line
      .replace(/(['"`])(?:[a-z]:)?[\\/][^'"`]*[\\/]([^\\/'"`]*)\1/gi, '$1$2$1')
      .replace(/(?:\b[a-z]:[\\/]|\\\\)(?:[^\\/:*?"<>|]*[\\/])*/gi, '')
      .replace(/(?<![\w.:/])\/(?:[^\s/:'"]+\/)+/g, '')
      .trim() || 'unknown error'
  );
}

/** The keys of `o` among `keys` (null and undefined stay as they are). */
const pick = (o, keys) => (o == null ? o : Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]])));
/**
 * One part of the whole statistics answer: exactly the fields its panel reads (board/statistics.js topRow,
 * attentionStrip and statFocusLine for the summary; costSectionOf, flowSectionOf, qualitySectionOf and machineSectionOf
 * for the tabs), so a panel drawn from its part shows what it shows from the whole answer, and never another tab's data.
 */
export function statPart(data, name) {
  const d = data ?? {};
  const sec = d.sections;
  const s = (keys) => (sec == null ? (sec ?? null) : pick(sec, keys));
  switch (name) {
    case 'summary':
      return {
        ...pick(d, ['windowDays', 'keyFigures', 'forecast', 'timeLogError', 'archiveUnread']),
        flow: d.flow ? { rightFirstTime: d.flow.rightFirstTime } : (d.flow ?? null),
        sections:
          sec == null
            ? (sec ?? null)
            : {
                windowDays: sec.windowDays,
                top: sec.top,
                cost: sec.cost ? { roles: sec.cost.roles ? { cache1h: sec.cost.roles.cache1h } : sec.cost.roles } : sec.cost,
                machine: sec.machine ? { turnCheck: sec.machine.turnCheck } : sec.machine,
              },
      };
    case 'cost':
      return {
        ...pick(d, ['windowDays', 'keyFigures', 'models', 'costPerDay', 'costPerMergedDay', 'nightWindow', 'orchestratorDays', 'notMeasured', 'metrics']),
        sections: s(['windowDays', 'cost', 'efficiency']),
      };
    case 'flow':
      return {
        ...pick(d, ['windowDays', 'keyFigures', 'inOutPerDay', 'donePerDay', 'perClass', 'excluded', 'blockers', 'guards', 'prompts', 'dialogNights']),
        sections: s(['windowDays', 'plans', 'filesAdded']),
      };
    case 'quality':
      return { ...pick(d, ['windowDays', 'flow']), sections: s(['windowDays', 'quality', 'autonomy', 'briefs']) };
    case 'machine':
      return { ...pick(d, ['windowDays', 'metrics', 'stuckWeeks']), sections: s(['windowDays', 'machine', 'settings']) };
    default:
      throw new Error(`no statistics part "${name}"`);
  }
}

/** contentStamp's last answer per file: { at (the file's times and size), stamp }. */
const stamps = new Map();
/** A file written this recently (ms) is always read: a second write of the same size may carry the same time. */
const STAMP_FRESH_MS = 2000;
/**
 * A file's content stamp for a cache key (its size and a short hash), 0 when it is missing. The file is read again only
 * when its times or size changed (every part ask takes a key, five per poll); the stamp itself follows the content.
 */
export function contentStamp(file, { fsImpl = fs } = {}) {
  try {
    // The times before the read: a write in between gives other times on the next ask, which then reads again.
    const st = fsImpl.statSync(file);
    const at = `${st.mtimeMs}:${st.ctimeMs}:${st.size}`;
    const known = stamps.get(file);
    if (known?.at === at) return known.stamp;
    const b = fsImpl.readFileSync(file);
    const stamp = `${b.length}:${crypto.createHash('sha1').update(b).digest('hex').slice(0, 16)}`;
    if (Date.now() - Math.max(st.mtimeMs, st.ctimeMs) > STAMP_FRESH_MS) stamps.set(file, { at, stamp });
    return stamp;
  } catch {
    return 0; // error-ignored: no queue file yet, read as an empty queue below
  }
}

/** statisticsData(ctx): the builders bound to the server's context, with their caches in this closure. */
/** A permission-prompt row in the board's slim form: the time and the counted fields only. */
function slimPromptRow(r) {
  return { time: r.time, event: r.event, tool: r.tool ?? null, first: r.first ?? null, mode: r.mode ?? null };
}

/**
 * The main session's permission prompts for the Statistics tab (PERM-1B): lib/eventStatistics.js promptStatistics over
 * the last `windowDays` days (the same window as the other figures, queueStatistics WINDOW_DAYS), from the prompt rows
 * and the `session` rows (an hour of main-session work). The same numbers as `ravenseat stats prompts` for that window.
 */
export function boardPrompts(rows, { now = Date.now(), windowDays = S.WINDOW_DAYS } = {}) {
  const out = ES.promptStatistics(rows ?? [], { from: now - windowDays * 86_400_000, to: now });
  return { ...out, days: windowDays };
}

/** boardPrompts, or null when it fails (the card then says so; the rest of the statistics still show). */
function boardPromptsOrNull(rows, windowDays = S.WINDOW_DAYS) {
  try {
    return boardPrompts(rows, { windowDays });
  } catch (e) {
    console.error(`the permission prompt figures failed: ${e?.message ?? e}`);
    return null;
  }
}

/** ST-DATA-1: a ciWatch row in the board's slim form (the verdict and counts only, never failures or excerpts). */
export function slimCiWatchRow(r) {
  return { time: r.time, event: 'ciWatch', sha: r.sha ?? null, verdict: r.verdict ?? null, runs: r.runs ?? null, red: r.red ?? null };
}

/** ST-DATA-1: an owner decision row in the board's slim form (no question text). */
export function slimDecisionRow(r) {
  return {
    time: r.time,
    event: 'decision',
    category: r.category ?? null,
    followed: r.followed ?? null,
    asked_at: r.asked_at ?? null,
    answered_at: r.answered_at ?? null,
  };
}

/** A compaction row as time and scope; a main session's (scope session) with its orchestrator mark (ST-DATA-1). */
export function slimCompactRow(r) {
  if (r.scope === 'session') return { time: r.time, scope: 'session', orchestrator: r.orchestrator === true };
  return { time: r.time, scope: r.scope ?? 'track' };
}

/** The parsed rows sorted into what the board reads (the same filters as before AUD-B4-4, now shared by both reads). */
export function sortTimeLogRows(all) {
  const rows = all.filter((r) => r?.event === 'done');
  // The flow rows apart (boardFlow), so the "done" rows stay exactly as before.
  // ST-DATA-1: a ciWatch row in its slim form (never its failures or excerpts).
  const events = all.filter((r) => ER.EVENTS.has(r?.event)).map((r) => (r.event === 'ciWatch' ? slimCiWatchRow(r) : r));
  // AUTO-3b: the dialog waits (lib/dialogAlert.js endRow), for "How long do dialogs wait at night?".
  const dialogs = all.filter((r) => r?.event === DN.EVENT);
  // The guards' decisions and the overrides (lib/guardLog.js), for "Guard decisions" (the page window); with the guard-slow
  // rows (ST-DATA-1), which its slow count reads.
  const guards = all.filter(
    (r) => GL.OVERRIDES.includes(r?.event) || r?.event === GL.EVENTS.deny || r?.event === GL.EVENTS.ask || r?.event === GL.EVENTS.slow,
  );
  // ST-DATA-1: the owner decision rows in a slim form, kept for later figures.
  const decisions = all.filter((r) => r?.event === 'decision').map(slimDecisionRow);
  // S3: the gate, flakyGate and (ST-DATA-1) gateLayer rows in a slim form (the numbers only, never an excerpt), for the
  // Machine and Quality sections; the compaction rows as time and scope (a main session's with its orchestrator mark).
  const gates = [];
  const compacts = [];
  // "Since you left" (lib/awaySummary.js): a track's red gate runs as time, track, kind and the red command names only.
  const redGates = [];
  // The card's History (lib/taskHistory.js, J5): every track gate run, red and green, in the same slim form.
  const trackGates = [];
  // PERM-1B: the main session's permission prompts (hook-approval-wait.mjs) in a slim form (tool, first word, mode).
  const prompts = [];
  for (const r of all) {
    if (r?.event === 'permission-prompt') prompts.push(slimPromptRow(r));
    if (r?.event === 'gate' || r?.event === 'flakyGate' || r?.event === 'gateLayer') gates.push(SX.slimGateRow(r));
    else if (r?.event === 'compact') compacts.push(slimCompactRow(r));
    if (r?.event === 'gate' && r.track) {
      const slim = { time: r.time, event: 'gate', track: r.track, kind: r.kind ?? null, ok: r.ok === false ? false : r.ok === true, failed: r.failed ?? [] };
      trackGates.push(slim);
      if (r.ok === false) redGates.push(slim);
    }
  }
  // JAM-9c: stuck, the stuck sweep's automatic fixes (lib/stuckSweep.js stuckRow).
  const stuck = all.filter((r) => r?.event === 'stuck-fixed');
  // STATS-INSIGHTS-2: the files added during a track and the automatic grants, as time and event (never the paths).
  const files = all.filter((r) => r?.event === 'files-added' || r?.event === 'files-auto-granted').map((r) => ({ time: r.time, event: r.event }));
  return { rows, events, guards, gates, compacts, redGates, trackGates, prompts, dialogs, stuck, decisions, files, activity: all.map((r) => TG.activityRow(r)) };
}

/**
 * ST-C-WINDOW-1: "Blockers" and "Guard decisions" over the page window (`windowDays`, the same as the other cards), no
 * longer a fixed 7 days. The shapes are unchanged: `blockers` as queueLogic.blockerSummary (the numbers of ravenseat
 * blockers), `guards` as lib/guardLog.js counts, with the top rules as `byRule` (statisticsSections.guardRules).
 * @param {object} queue  the queue with its archived tasks
 * @param {object[]} guardRows  the guard rows of the time log (sortTimeLogRows().guards)
 * @param {{ now?: number, windowDays?: number }} o
 */
export function windowedBlockersAndGuards(queue, guardRows, { now = Date.now(), windowDays = S.WINDOW_DAYS } = {}) {
  const days = Number(windowDays) > 0 ? Number(windowDays) : S.WINDOW_DAYS;
  const from = now - days * 86_400_000;
  return {
    blockers: L.blockerSummary(queue, { now, days }),
    guards: { ...GL.counts(guardRows ?? [], { from }), byRule: SX.guardRules(guardRows, { from }) },
  };
}

/**
 * ST-DATA-1: the queues the statistics read. `queue`: a copy with the archived changelog of the window joined
 * (lib/changelogArchive.js statisticsQueue; the right-first-time, reopen and owner figures read it); `costQueue`: that
 * queue without the tasks of a client that reports no token use (lib/costMeasures.js measuredQueue, as `ravenseat cost`),
 * for the cost figures; `notMeasuredLine`: the one-line note on those tasks (null when none finished in the window).
 * Never throws for the archive (its error is in `archive.error`).
 * @param {object} queue the queue with its archived tasks (queueArchive.withArchive)
 * @param {{ folder: string, now?: number, windowDays?: number, read?: Function }} o  `read` replaces
 *   CA.statisticsQueue (the board passes its cached read)
 */
export function statisticsQueues(queue, { folder, now = Date.now(), windowDays = SX.EFFICIENCY_DAYS, read = null } = {}) {
  const CA = require('../../lib/changelogArchive.js');
  const CM = require('../../lib/costMeasures.js');
  const from = now - windowDays * 86_400_000;
  const joined = (read ?? CA.statisticsQueue)(folder, queue, { from });
  const { queue: costQueue, notMeasured } = CM.measuredQueue(joined.queue);
  const since = new Date(now - S.WINDOW_DAYS * 86_400_000).toISOString();
  return { queue: joined.queue, costQueue, notMeasured, notMeasuredLine: CM.notMeasuredLine(notMeasured, { since }), archive: joined.archive };
}

/** ST-INSIGHT-ROLES: a 1 h cache read after a 5 min gap under this share: the 5 min cache is likely cheaper. */
export const CACHE_1H_MIN_PCT = 10;
/** ST-INSIGHT-ROLES: the Needs attention item needs at least this many tokens written at 1 h in the window. */
export const CACHE_1H_ATTENTION_TOKENS = 1_000_000;
/** STATS-BOARD-NOISE-1: and at least this share (%) of the subagents' cache writes at 1 h. */
export const CACHE_1H_MIN_WRITE_PCT = 1;
/** STATS-BOARD-NOISE-1: this many usage events in a row on the other cache TTL are a change of it (lastCacheTtlChange). */
export const CACHE_TTL_CHANGE_RUN = 5;

/** A task's fix rounds as lib/costMeasures.js splitBy counts them (the resumed fix rounds, else cost.phases.fix_rounds). */
function fixRoundsOf(o) {
  const resumed = (Array.isArray(o?.resumed) ? o.resumed : []).filter((r) => r?.reason === 'fix').length;
  return resumed || Number(o?.cost?.phases?.fix_rounds) || 0;
}

/** Fix rounds per task (0.4 = 4 rounds in 10 tasks), null without tasks. */
const fixRate = (rounds, tasks) => (tasks > 0 ? Math.round((rounds / tasks) * 100) / 100 : null);

/** splitBy's groups (per value and class) joined per value: tasks, USD and fix rounds per task, most tasks first. */
export function valueRows(split) {
  const per = new Map();
  for (const g of split?.groups ?? []) {
    const p = per.get(g.value) ?? { name: g.value, runs: 0, usd: 0, fix_rounds: 0 };
    p.runs += Number(g.tasks) || 0;
    p.usd += Number(g.usd) || 0;
    p.fix_rounds += Number(g.fix_rounds) || 0;
    per.set(g.value, p);
  }
  return [...per.values()]
    .map((p) => ({ ...p, usd: Math.round(p.usd * 100) / 100, fix_rate: fixRate(p.fix_rounds, p.runs) }))
    .sort((a, b) => b.runs - a.runs || a.name.localeCompare(b.name));
}

/**
 * The 1 h cache line: tokens written at 1 h and the share of cache reads made after a 5 min gap (the reads only a 1 h
 * cache keeps), summed over the roles that record it. `verdict` '5m' (likely cheaper) under CACHE_1H_MIN_PCT, '1h'
 * (pays off) otherwise, null when nothing was written at 1 h or no read gap was recorded. `attention` when the verdict
 * is '5m' and at least CACHE_1H_ATTENTION_TOKENS were written at 1 h.
 * FIX-STATS-INSIGHTS-2 (H1): only subagent roles that wrote at 1 h count. The orchestrator row (the main session, never
 * governed by subagentPromptCacheTtl) and a role that wrote nothing at 1 h (it ran with the 5 min cache) would dilute
 * the share toward 0 and give a false '5m' verdict.
 * STATS-BOARD-NOISE-1: no `attention` either when the 1 h writes are under CACHE_1H_MIN_WRITE_PCT of the subagents' cache
 * writes (5 min and 1 h): they already run on the 5 min cache.
 */
export function cache1hLine(roles) {
  let written = 0;
  let written5m = 0;
  let read = 0;
  let after = 0;
  let recorded = false;
  for (const r of roles ?? []) {
    if (r?.name === 'orchestrator') continue;
    const t = r?.tokens ?? {};
    const w = Number(t.cache_written_1h) || 0;
    written5m += Number(t.cache_written_5m) || 0;
    if (w <= 0) continue;
    written += w;
    if (t.cache_read_after_5m != null) {
      recorded = true;
      after += Number(t.cache_read_after_5m) || 0;
      read += Number(t.cache_read) || 0;
    }
  }
  const pct = recorded && read > 0 ? Math.round((after / read) * 1000) / 10 : null;
  const verdict = written > 0 && pct != null ? (pct < CACHE_1H_MIN_PCT ? '5m' : '1h') : null;
  const inUse = written >= CACHE_1H_ATTENTION_TOKENS && written * 100 >= (written + written5m) * CACHE_1H_MIN_WRITE_PCT;
  return { written, read_after_5m_pct: pct, verdict, attention: verdict === '5m' && inUse };
}

/**
 * STATS-BOARD-NOISE-1: when the subagents' cache TTL last changed in [from, to), or null without a change. The time log
 * has no row for the setting itself, so it is read from what the agents wrote: each usage event with cache writes counts
 * as the TTL it wrote most of, and a change is CACHE_TTL_CHANGE_RUN events in a row on the other TTL (a few agents still
 * finishing on the old one are no change). The time is the first event of that row.
 * @returns {number|null} ms
 */
export function lastCacheTtlChange(events, { from = -Infinity, to = Infinity } = {}) {
  const writes = [];
  for (const h of events ?? []) {
    const t = Date.parse(h?.time ?? '');
    if (!Number.isFinite(t) || t < from || t >= to) continue;
    const five = Number(h?.tokens?.cache_written_5m) || 0;
    const hour = Number(h?.tokens?.cache_written_1h) || 0;
    if (five + hour > 0) writes.push({ t, ttl: hour > five ? '1h' : '5m' });
  }
  writes.sort((a, b) => a.t - b.t);
  let ttl = null; // the TTL in use; null until the first full row
  let row = { ttl: null, t: 0, n: 0 };
  let changed = null;
  for (const w of writes) {
    row = w.ttl === row.ttl ? { ...row, n: row.n + 1 } : { ttl: w.ttl, t: w.t, n: 1 };
    if (row.n < CACHE_TTL_CHANGE_RUN || row.ttl === ttl) continue;
    if (ttl) changed = row.t;
    ttl = row.ttl;
  }
  return changed;
}

/**
 * STATS-THINKING-BOX-1: per agent type the model and the effort most of its agents in [from, to) ran with (a tie goes to
 * the agent seen first; the effort falls back to the agent definition's), null when not recorded, and `model_set`, the
 * models.<type> value in queue.config.json (null: the agent's own file decides).
 * @returns {(type: string) => { model: string|null, effort: string|null, model_set: string|null }}
 */
function roleSettings({ events, rows, types, from, to, models }) {
  const CM = require('../../lib/costMeasures.js');
  const byKey = { model: CM.agentSettings(rows, 'model'), effort: CM.agentSettings(rows, 'effort') };
  const efforts = CM.agentDefinitionEfforts();
  const agents = new Map();
  for (const h of events ?? []) {
    const t = Date.parse(h?.time ?? '');
    if (!Number.isFinite(t) || t < from || t >= to) continue;
    const type = (h.type && h.type !== 'unknown' ? h.type : types.get(h.agent)) ?? 'unknown';
    if (!agents.has(type)) agents.set(type, new Set());
    agents.get(type).add(h.agent);
  }
  const most = (type, key) => {
    const n = new Map();
    for (const a of agents.get(type) ?? []) {
      const v = byKey[key].get(a)?.value;
      if (v != null) n.set(v, (n.get(v) ?? 0) + 1);
    }
    return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  };
  return (type) => {
    const set = models && Object.hasOwn(models, type) && typeof models[type] === 'string' ? models[type].trim().toLowerCase() : '';
    return {
      model: most(type, 'model'),
      effort: most(type, 'effort') ?? (Object.hasOwn(efforts, type) ? efforts[type] : null),
      model_set: set && set !== 'none' ? set : null,
    };
  };
}

/**
 * ST-INSIGHT-ROLES: the Roles & models card's numbers over [from, to). `roles`: lib/costMeasures.js agentTypeCost per
 * agent type (the orchestrator as its own row when `orchestrator`, orchestratorSplit's answer, has sessions), each with
 * runs (agents, the orchestrator's sessions), USD, the fix rounds per task of the tasks the type worked on (null for the
 * orchestrator) and the thinking share of its output (null when not recorded); `models`: splitBy by `model` and by
 * `effort` joined per value; `cache1h`: cache1hLine. Numbers only. Each part has a `state`: 'ok', 'empty' or 'error'.
 * @param {{ events: object[], rows: object[], queue: object, orchestrator?: object|null, from: number, to: number,
 *   isReviewer: (type: string) => boolean }} input  `events` timeCost.usageEvents, `rows` the time log's done rows,
 *   `queue` the measured queue (costMeasures.measuredQueue)
 */
export function rolesAndModels({ events, rows, queue, orchestrator = null, from, to, isReviewer, agentModels = null }) {
  const CM = require('../../lib/costMeasures.js');
  let roles;
  try {
    const orch = orchestrator?.state === 'ok' ? orchestrator : null;
    const types = CM.agentTypesFromQueue(queue);
    const list = CM.agentTypeCost(events ?? [], { from, to, orchestrator: orch, types });
    // The fix rounds of the tasks each type worked on (by start date, as splitBy reads the window).
    const fix = new Map();
    for (const o of queue?.tasks ?? []) {
      const agents = Array.isArray(o?.cost?.agents) ? o.cost.agents.filter(Boolean) : [];
      if (!agents.length || !['done', 'cancelled'].includes(o.status)) continue;
      if (!(Date.parse(o.started ?? o.done ?? '') >= from)) continue;
      const n = fixRoundsOf(o);
      for (const type of new Set(agents.map((x) => x.type ?? 'unknown'))) {
        const f = fix.get(type) ?? { tasks: 0, rounds: 0 };
        f.tasks += 1;
        f.rounds += n;
        fix.set(type, f);
      }
    }
    const settingsOf = roleSettings({ events, rows, types, from, to, models: agentModels });
    // STATS-INSIGHTS-2: the USD of the thinking and its share of the role's cost, beside the share of its output.
    const thinking = SX.thinkingCost(events, { from, to, types });
    const rowsOut = list.map((p) => {
      const f = p.type === 'orchestrator' ? null : fix.get(p.type);
      const s = p.split;
      return {
        name: p.type,
        runs: p.agents,
        // FIX-STATS-INSIGHTS-2 (M13): the finished tasks the fix rate rests on (null for the orchestrator).
        tasks: f ? f.tasks : p.type === 'orchestrator' ? null : 0,
        usd: p.usd,
        fix_rate: f ? fixRate(f.rounds, f.tasks) : null,
        thinking_pct: s?.tokens > 0 ? Math.round((s.thinking / s.tokens) * 100) : null,
        thinking_usd: s?.tokens > 0 ? (thinking[p.type]?.usd ?? null) : null,
        thinking_cost_pct: s?.tokens > 0 ? (thinking[p.type]?.pct ?? null) : null,
        ...(p.type === 'orchestrator' ? {} : settingsOf(p.type)),
        tokens: p.tokens,
      };
    });
    // STATS-BOARD-NOISE-1: the 1 h cache is judged on the time since its TTL last changed; without a change, the window.
    const changed = lastCacheTtlChange(events, { from, to });
    const since = changed == null ? rowsOut : CM.agentTypeCost(events, { from: changed, to, types }).map((p) => ({ name: p.type, tokens: p.tokens }));
    roles = { state: rowsOut.length ? 'ok' : 'empty', rows: rowsOut.map(({ tokens, ...r }) => r), cache1h: cache1hLine(since) };
  } catch (e) {
    roles = { state: 'error', error: pageError(e) };
  }
  let models;
  try {
    const split = (key) => valueRows(CM.splitBy({ queue, rows: rows ?? [], isReviewer, key, from }));
    const model = split('model');
    const effort = split('effort');
    models = { state: model.length || effort.length ? 'ok' : 'empty', model, effort };
  } catch (e) {
    models = { state: 'error', error: pageError(e) };
  }
  return { roles, models };
}

/**
 * ST-INSIGHT-AUTONOMY: the Quality and autonomy tab's two tables over [from, to).
 *   steps      per automatic step (receive, defer, fix, ...) completed, failed and done by hand first, from the rows of
 *              auto-transitions.log.jsonl (lib/autonomyLog.js usageCounters); only steps with any of the three
 *   agreement  per decision category the share of followed answers and the median answer time (decisionRows.agreement)
 * Each part has a `state`: 'ok', 'empty' or 'error' (with `error`); a read error stops only its own part.
 * @param {{ readSteps: () => object[], decisions: object[]|null, decisionsError?: string|null, from: number, to: number }} input
 *   `readSteps` reads the autonomy log (throws on a read error), `decisions` the time log's decision rows (slim form),
 *   `decisionsError` the time log's read error (a missing log is no error: it is empty)
 */
export function autonomySection({ readSteps, decisions, decisionsError = null, from, to }) {
  let steps;
  try {
    const inWin = AL.selectRows(readSteps(), { since: from }).filter((r) => Date.parse(r.time) < to);
    const rows = Object.entries(AL.usageCounters(inWin))
      .map(([step, c]) => ({ step, completed: c.completed, failed: c.failed, manualFirst: c.manualFirst }))
      .filter((r) => r.completed + r.failed + r.manualFirst > 0)
      .sort((a, b) => (a.step < b.step ? -1 : a.step > b.step ? 1 : 0));
    steps = { state: rows.length ? 'ok' : 'empty', rows };
  } catch (e) {
    steps = { state: 'error', error: pageError(e) };
  }
  let agreement;
  try {
    if (decisionsError) throw new Error(String(decisionsError));
    const rows = DR.agreement(decisions ?? [], { from, to });
    agreement = { state: rows.length ? 'ok' : 'empty', rows, min: DR.AGREEMENT_MIN };
  } catch (e) {
    agreement = { state: 'error', error: pageError(e) };
  }
  return { steps, agreement };
}

// ---- ST-INSIGHT-HEALTH: the health signals (plans/statistics-ui-ux-og-data-gjennomgang-2026-12-17.md § 2, 6 to 8) ----
// Numbers only, each with a `state` ('ok', 'empty' or 'error' with `error`), so one broken signal never hides the rest.

/**
 * The per-turn token check (lib/costMeasures.js turnCheck over the time log's done rows): per agent type the recent
 * median output and thinking per turn against the baseline days before, and the warnings over 2x. A warning without its
 * own Claude Code version gets the version most recent agents ended on (turnCheck's `versions`, most agents first).
 */
export function turnSpikes(rows, { now = Date.now() } = {}) {
  try {
    const CM = require('../../lib/costMeasures.js');
    const c = CM.turnCheck(rows ?? [], { now });
    const top = c.versions?.[0]?.version ?? null;
    return {
      state: c.perType.length ? 'ok' : 'empty',
      recent_hours: c.recent_hours,
      days: c.days,
      perType: c.perType,
      warnings: c.warnings.map((w) => ({ type: w.type, metric: w.metric, value: w.value, median: w.median, n: w.n, ratio: w.ratio, version: w.version ?? top })),
      versions: c.versions,
    };
  } catch (e) {
    return { state: 'error', error: pageError(e) };
  }
}

/** The ciWatch verdicts that mean a red CI on code (cli/ciWatch.mjs logs a code failure as 'check'). */
const CI_RED = new Set(['check', 'red']);

/**
 * The CI pass rate after a push over [from, to): green / (green + red) over the ciWatch rows (slim form: the verdict
 * and commit only), one per commit: a push watched twice counts once, with its last result; a row without a commit counts
 * on its own. No run, a time-out and an infrastructure failure are counted apart and left out of the rate.
 */
export function ciPassRate(events, { from, to = Infinity } = {}) {
  try {
    const c = { green: 0, red: 0, none: 0, timeout: 0, infra: 0, other: 0 };
    // Per commit the last row in the window (a tie: the later one in the log).
    const last = new Map();
    for (const r of events ?? []) {
      if (r?.event !== 'ciWatch') continue;
      const t = Date.parse(r.time ?? '');
      if (!(t >= from && t < to)) continue;
      const key = r.sha || Symbol('no sha');
      if (!(last.get(key)?.t > t)) last.set(key, { t, r });
    }
    for (const { r } of last.values()) {
      if (r.verdict === 'green') c.green++;
      else if (CI_RED.has(r.verdict)) c.red++;
      else if (r.verdict === 'none' || r.verdict === 'timeout' || r.verdict === 'infra') c[r.verdict]++;
      else c.other++;
    }
    const judged = c.green + c.red;
    const all = judged + c.none + c.timeout + c.infra + c.other;
    return { state: all ? 'ok' : 'empty', ...c, judged, rate_pct: judged ? Math.round((c.green / judged) * 100) : null };
  } catch (e) {
    return { state: 'error', error: pageError(e) };
  }
}

/** A calm-machine load from here: the check itself became slower; a load now from here (calm low): a busy machine (as lib/gateHealth.js). */
export const GATE_SLOWER = 1.5;
export const GATE_BUSY = 2;

/**
 * Per check command its load (lib/gateHealth.js loadFactor over the window's gate rows): `loadNow` the latest green time
 * against the best, `loadCalm` the calm-machine median against the best, and the reading: 'slower' (loadCalm >=
 * GATE_SLOWER), 'busy' (loadNow >= GATE_BUSY with a low calm one), 'not measured' (loadNow >= GATE_BUSY with too few calm
 * runs to say why; the board prints the word as it is) or 'ok'. Only commands with enough green timed runs.
 * `calmFreePct`: the load guard's all-slots free memory in use (as `ravenseat gates --health`); its default when not above 0.
 */
export function gateLoad(gateRows, { from = -Infinity, calmFreePct = null } = {}) {
  try {
    const GH = require('../../lib/gateHealth.js');
    // cicd-RV108: gateHealth's own thresholds once it exports them (WIRE), so the two cannot drift; these as the fallback.
    const slower = Number.isFinite(GH.SLOWER) ? GH.SLOWER : GATE_SLOWER;
    const busy = Number.isFinite(GH.LOAD_NOW) ? GH.LOAD_NOW : GATE_BUSY;
    const inWin = (gateRows ?? []).filter((r) => Date.parse(r?.time ?? '') >= from);
    const reading = (c) => {
      if (c.loadCalm != null && c.loadCalm >= slower) return 'slower';
      if (c.loadNow < busy) return 'ok';
      return c.loadCalm == null ? 'not measured' : 'busy';
    };
    const rows = GH.gateHealth(inWin, { calmFreePct: calmFreePct > 0 ? calmFreePct : GH.CALM_FREE_PCT })
      .commands.filter((c) => c.loadNow != null)
      .map((c) => ({
        command: c.command,
        loadNow: c.loadNow,
        loadCalm: c.loadCalm,
        reading: reading(c),
      }));
    return { state: rows.length ? 'ok' : 'empty', rows };
  } catch (e) {
    return { state: 'error', error: pageError(e) };
  }
}

/** The compactions since `from`: the tracks' and the main sessions' apart, the orchestrator's among the main sessions. */
export function compactionCounts(compacts, { from = -Infinity } = {}) {
  try {
    let tracks = 0;
    let session = 0;
    let orchestrator = 0;
    for (const c of compacts ?? []) {
      if (!(Date.parse(c?.time ?? '') >= from)) continue;
      if (c.scope === 'session') {
        session++;
        if (c.orchestrator) orchestrator++;
      } else tracks++;
    }
    return { state: tracks + session ? 'ok' : 'empty', tracks, session, orchestrator };
  } catch (e) {
    return { state: 'error', error: pageError(e) };
  }
}

/**
 * The cost with no task over [from, to) split by reason (lib/costMeasures.js unknownSources): per reason its text, USD,
 * agents and the top 4 agent types. `exists` says whether an id is a queue task (archive included).
 */
export function unlinkedReasons(events, { from, to = Infinity, exists }) {
  try {
    const CM = require('../../lib/costMeasures.js');
    const inWin = (events ?? []).filter((h) => {
      const t = Date.parse(h?.time ?? '');
      return t >= from && t < to;
    });
    const u = CM.unknownSources(inWin, { exists });
    const reasons = u.reasons.map((r) => ({ reason: r.reason, text: r.text ?? r.reason, usd: r.usd, agents: r.agents, types: r.types.slice(0, 4) }));
    return { state: reasons.length ? 'ok' : 'empty', usd: u.usd, agents: u.agents, reasons };
  } catch (e) {
    return { state: 'error', error: pageError(e) };
  }
}

/** How long the Timeline's range or backtest may take in the worker before it is given up (ctx.SCHEDULE_TIMEOUT_MS in tests). */
export const SCHEDULE_TIMEOUT_MS = 180_000;
/** The parts of the Timeline that are counted in the worker, never on the server's thread. */
const SLOW_PARTS = Object.freeze(['band', 'backtest']);

/**
 * One slow part of the Timeline: the range per step (band) or the backtest, on the queue with its archive
 * (scheduleUncertainty.withHistory). It reads the files itself, so the worker gets paths and never a copy of the queue.
 * @param {string} part one of SLOW_PARTS
 * @param {{ FILE: string, FOLDER: string, now: number, caps: { quotaSlots: number|null, loadSlots: number|null } }} input
 */
export function timelinePart(part, { FILE, FOLDER, now, caps }) {
  const { queue } = UNC.withHistory(SF.readQueueOrEmpty(FILE), FOLDER);
  return part === 'band' ? UNC.uncertainty(queue, { now, ...caps }) : UNC.backtest(queue, { now });
}

export function statisticsData(ctx) {
  const { ROOT, REAL } = ctx;

  /**
   * The history of one task for /api/task: the queue with its archive, the cached time log rows (flow rows and the track
   * gate runs) and the review rows of the finding log. Null when it cannot be built (the panel then says so; the rest of
   * the answer is unchanged).
   */
  function historyFor(o, queue) {
    try {
      const log = timeLogRows();
      let findings = [];
      try {
        findings = FL.read(null, { since: o.added_at ?? null, includeArchive: true }).rows;
      } catch {
        findings = []; // no finding log yet: the review rounds are left out
      }
      return HIST.taskHistory({ task: o, queue, rows: [...(log.events ?? []), ...(log.trackGates ?? [])], findings, now: Date.now() });
    } catch {
      return null;
    }
  }

  // The usage from the time log (night cost and the weekly quota), computed again only when the time log or the config file
  // (its `prices`) has changed. Every build asks for it before it prices anything else.
  let usageCache = { key: null, list: [] };
  function usage() {
    const log = timeLogRows();
    const key = `${log.key}|${mtimeOf(CONFIG_FILE)}`;
    if (usageCache.key !== key) {
      TK.setPriceOverrides(undefined); // the prices are read again from the file
      usageCache = { key, list: TK.usageEvents(log.rows) };
    }
    return usageCache.list;
  }

  // ---- The statistics: the time log is read only when it has changed, the result is cached -------------
  let logCache = { key: null, rows: [], events: [], error: null };
  function timeLogRows() {
    // The current file and the monthly archives (lib/timeLogArchive.js): the statistics read all of it, so a rotation
    // changes no number; the key changes when either does.
    const key = TA.signature(ctx.TIME_LOG);
    if (key === 'missing') return { key: 'missing', rows: [], events: [], error: 'ENOENT' };
    if (logCache.key !== key) {
      // AUD-B4-4: a log that only grew (same archives, a longer current file) is read from where the last read stopped,
      // never the whole ~10 MB again for each new line.
      const grown = tailRows(key);
      if (grown) {
        logCache = { ...joinRows(logCache, sortRows(grown.all)), key, tail: grown.tail };
        return logCache;
      }
      // Only the "done" rows are needed (usage and context); the gate rows (most of them) are dropped at once.
      let read;
      try {
        read = readWhole();
      } catch (e) {
        return { key: 'missing', rows: [], events: [], error: e?.code ?? 'does not exist' };
      }
      logCache = { ...sortRows(TK.readRows(read.text)), key, error: null, tail: read.tail };
    }
    return logCache;
  }

  /** The archive part of a time log signature (everything after the current file's stamp). */
  const archivePart = (key) => String(key).split('|').slice(1).join('|');
  /** The byte length of `text` up to and with its last newline (what a later tail read starts after). */
  const wholeLines = (text) => {
    const end = text.lastIndexOf('\n');
    return end < 0 ? 0 : Buffer.byteLength(text.slice(0, end + 1), 'utf8');
  };

  /**
   * The whole log as TA.readText reads it (the archives oldest first, then the current file), and where a tail read
   * would start in the current file. Throws as readText does when nothing can be read.
   */
  function readWhole() {
    const before = archivePart(TA.signature(ctx.TIME_LOG));
    const texts = [];
    for (const a of TA.archives(ctx.TIME_LOG)) {
      try {
        texts.push(fs.readFileSync(a.file, 'utf8'));
      } catch {
        /* moved away while listing: its rows are elsewhere or gone (as in TA.readText) */
      }
    }
    let current = null;
    try {
      current = fs.readFileSync(ctx.TIME_LOG, 'utf8');
    } catch (e) {
      if (!texts.length) throw e;
    }
    if (current != null) texts.push(current);
    const text = texts.map((t) => (t && !t.endsWith('\n') ? `${t}\n` : t)).join('');
    // A rotation while reading leaves no tail: the next change reads the whole log again.
    const after = archivePart(TA.signature(ctx.TIME_LOG));
    return { text, tail: current == null || before !== after ? null : { archives: after, offset: wholeLines(current) } };
  }

  /**
   * The rows written to the current file since the last read, or null when a whole read is needed: no earlier read,
   * the archives changed (a rotation), the file is shorter, or the byte before the stop is not a line end (rewritten).
   */
  function tailRows(key) {
    const tail = logCache.tail;
    if (!tail || logCache.error || archivePart(key) !== tail.archives) return null;
    let fd = null;
    try {
      fd = fs.openSync(ctx.TIME_LOG, 'r');
      const size = fs.fstatSync(fd).size;
      if (size < tail.offset) return null;
      const from = Math.max(0, tail.offset - 1);
      const buf = Buffer.alloc(size - from);
      let got = 0;
      while (got < buf.length) {
        const n = fs.readSync(fd, buf, got, buf.length - got, from + got);
        if (n <= 0) break;
        got += n;
      }
      if (tail.offset > 0 && buf[0] !== 0x0a) return null;
      const added = buf.subarray(tail.offset - from, got);
      const end = added.lastIndexOf(0x0a);
      const text = end < 0 ? '' : added.subarray(0, end + 1).toString('utf8');
      return { all: TK.readRows(text), tail: { archives: tail.archives, offset: tail.offset + (end < 0 ? 0 : end + 1) } };
    } catch {
      return null;
    } finally {
      if (fd != null) {
        try {
          fs.closeSync(fd);
        } catch {
          // error-ignored: a descriptor that will not close changes no row
        }
      }
    }
  }

  /** The earlier read's sorted rows with the new ones after them (new arrays; the old cache is never changed). */
  function joinRows(old, add) {
    const out = {};
    for (const k of ['rows', 'events', 'dialogs', 'guards', 'gates', 'compacts', 'redGates', 'trackGates', 'prompts', 'stuck', 'decisions', 'files', 'activity'])
      out[k] = add[k].length ? [...(old[k] ?? []), ...add[k]] : (old[k] ?? []);
    out.error = null;
    return out;
  }

  /** The parsed rows sorted into what the board reads (module level since ST-DATA-1, so a test reaches it). */
  const sortRows = sortTimeLogRows;

  /** The forecast for the board; an error never stops the state or the statistics (the box is then left out). */
  function boardForecast(queue) {
    try {
      return FC.boardForecast(queue);
    } catch (e) {
      console.error(`the forecast failed: ${e?.message ?? e}`);
      return null;
    }
  }

  /** The plan register for the flow figures (the findings' causes), or null when it is missing or cannot be read. */
  function flowPlans() {
    try {
      return fs.existsSync(ctx.PLAN_FILE) ? P.normalize(JSON.parse(fs.readFileSync(ctx.PLAN_FILE, 'utf8'))) : null;
    } catch {
      return null; // error-ignored: the findings are one input of the right-first-time figure
    }
  }

  /** The flow figures for the page's window (lib/eventStatistics.js, the same as in ravenseat cost); an error leaves the box out. */
  function boardFlow(queue, events, windowDays = S.WINDOW_DAYS) {
    try {
      const to = Date.now();
      // Read fresh, as the config file is in the cache key. One that does not parse gives the defaults (no gates), which
      // would read as "off": then the setting is not known.
      const fresh = KK.config({ fresh: true });
      return ES.flowStatistics(queue, events ?? [], {
        baseGateOn: fresh.configError ? null : require('../../lib/baseHealth.js').baseGateSetup(fresh).enabled,
        from: to - windowDays * 86_400_000,
        to,
        plans: flowPlans(),
        reviewerTypes: L.REVIEWER_TYPES,
        revertedCommits: ctx.revertedNow(),
      });
    } catch (e) {
      console.error(`the flow figures failed: ${e?.message ?? e}`);
      return null;
    }
  }

  // The Claude Code settings files that may set autoCompactWindow (the context cap), in precedence order.
  const COMPACT_FILES = [
    ['.claude/settings.local.json', path.join(ROOT, '.claude', 'settings.local.json')],
    ['.claude/settings.json', path.join(ROOT, '.claude', 'settings.json')],
    ['~/.claude/settings.json', path.join(require('../../lib/clients/claude/folder.js').claudeDir(), 'settings.json')],
  ];
  // Read once at start, in the real data folder (as before the split).
  const FINDINGS_FILE = path.join(REAL.FOLDER, 'findings.jsonl');
  const RATE_FILE = path.join(REAL.FOLDER, RL.FILE);
  // ST-DATA-1: the config file (where KK.config reads it: the root or the .ravenseat/ folder), for the cache key.
  const CONFIG_FILE = (() => {
    try {
      return KK.configFile();
    } catch {
      return null; // error-ignored: no root found, so no config file in the key (mtimeOf gives 0)
    }
  })();
  /** A file's mtime for a cache key, 0 when it is missing. */
  function mtimeOf(file) {
    try {
      return fs.statSync(file).mtimeMs;
    } catch {
      return 0; // not there (yet)
    }
  }
  /**
   * A JSON file, or null when it is missing or broken (a settings file the owner is editing, say): the figure then falls
   * back (300k cap, no quota reading).
   */
  function jsonOrNull(file) {
    return orNull(() => JSON.parse(fs.readFileSync(file, 'utf8'))); // node-safety-ok: a file with a BOM reads as null
  }

  // CODEX-COMPACT-1: the quota of a leading client without a status line (Codex, Antigravity), from lib/clientQuota.js. Its
  // reader is async and can take 15 seconds (Antigravity), so it is asked beside the builds, at most once per
  // RL.WRITE_INTERVAL_MS, and its answer is an input of the next build (statKey). `value` has the shape of the saved status line.
  let clientReading = { host: null, at: 0, value: null, pending: null };
  const WINDOW_KEYS = { 300: 'five_hour', 10_080: 'seven_day' };
  /** quotaOf's answer as the status line's reading, or null when it has neither window. */
  function asObserved(q) {
    const windows = (q?.windows ?? []).filter((w) => WINDOW_KEYS[w.minutes]);
    if (!windows.length || !Number.isFinite(q.measured)) return null;
    return {
      time: new Date(q.measured).toISOString(),
      ...Object.fromEntries(windows.map((w) => [WINDOW_KEYS[w.minutes], { used_percentage: w.used, resets_at: w.resetsAt === null ? null : w.resetsAt / 1000 }])),
    };
  }
  /** Asks the leading client's reader when it is due (ctx.QUOTA_NOW: the clock in tests); never waits for it. */
  function askClientQuota() {
    const now = ctx.QUOTA_NOW?.() ?? Date.now();
    const folder = path.dirname(RATE_FILE);
    const client = require('../../lib/hostSession.js').hostClient({ folder });
    const host = client?.quota && !RL.windowsReader(client) ? client.id : null;
    const same = clientReading.host === host;
    if (same && (!host || clientReading.pending || now - clientReading.at < RL.WRITE_INTERVAL_MS)) return;
    const mine = { host, at: now, value: same ? clientReading.value : null, pending: null };
    clientReading = mine;
    if (!host) return;
    const quotaOf = ctx.QUOTA_OF ?? require('../../lib/clientQuota.js').quotaOf;
    mine.pending = (async () => asObserved(await quotaOf(host, { folder })))()
      .catch(() => null) // error-ignored: no reading, so the tile keeps its text for that
      .then((value) => Object.assign(mine, { value, pending: null }));
  }
  /** The reading for the quota tile: the status line's when the leading client wrote it, else that client's own. */
  const observedNow = () =>
    RL.forHost(jsonOrNull(RATE_FILE), { folder: path.dirname(RATE_FILE) }) ?? (ctx.clientReadingNow ? ctx.clientReadingNow() : clientReading.value);

  /**
   * The transcripts folder of the main tree, from the host's adapter (HN-3a, form H: lib/eventStatistics.js
   * hostTranscripts; QUEUE_TRANSCRIPTS overrides), as cli/events.mjs. A host without transcripts gives '' (no folder).
   */
  const TRANSCRIPTS_DIR = () => require('../../lib/eventStatistics.js').hostTranscripts().transcriptsDir(ctx.MAIN_TREE);

  // COST-SAME-1: the verdict per main transcript (did the session work in another repo), kept between builds.
  const repoVerdicts = new Map();
  /**
   * The event rows without the main sessions that worked in another repo, by the filter `ravenseat cost` uses
   * (statisticsSections.sessionRowsHere), over the window and the one before it. On an error every session is kept, as
   * unknown.
   */
  function sessionsHere(log, windowDays) {
    const rows = log.events ?? [];
    try {
      const now = Date.now();
      return SX.sessionRowsHere({
        rows,
        from: now - Math.max(2 * windowDays, SX.EFFICIENCY_DAYS) * 86_400_000,
        to: now + 1,
        reader: ES.hostTranscripts(),
        folder: TRANSCRIPTS_DIR(),
        roots: () => SX.projectRoots(ctx.MAIN_TREE, require('../../lib/queueGit.js').makeGit(ctx.MAIN_TREE)),
        neutral: SX.neutralFolders(),
        cache: repoVerdicts,
      });
    } catch (e) {
      console.error(`the main sessions' repo check failed: ${e?.message ?? e}`);
      return { rows, other: [], unknown: [...new Set(rows.filter((r) => r?.event === 'session' && r.session_id).map((r) => r.session_id))] };
    }
  }

  /**
   * The reworked sections (lib/statisticsSections.js: top row, Cost and tokens, Machine, Quality); an error leaves them
   * out and the older charts still show.
   */
  function boardSections(queue, log, stat, cap, costQueue = null, windowDays = S.WINDOW_DAYS, sessions = sessionsHere(log, windowDays)) {
    try {
      let findings = [];
      try {
        findings = FL.read(null, { since: Date.now() - windowDays * 86_400_000, includeArchive: true }).rows;
      } catch {
        findings = []; // error-ignored: no finding log yet, or a data folder without one
      }
      // PG-6 (lib/planPostCheck.js): the built plans against their estimates, with plans.postCheck on. The success
      // measure is read through the /api/doc guard (queueBoard.readDocument), only for a plan with a decision source.
      const fresh = KK.config({ fresh: true });
      let postCheck = null;
      if (require('../../lib/planPostCheck.js').postCheckSetup(fresh).on) {
        const reg = flowPlans();
        const readDoc = (p) => {
          const r = T.readDocument(ctx.SOURCE_ROOT, p, { fs, path });
          return r.ok ? r.text : null;
        };
        if (reg?.entries?.length)
          postCheck = { entries: reg.entries, measureFor: (e) => require('../../lib/planPostCheck.js').decisionMeasure(e, readDoc) };
      }
      const out = SX.sections({
        queue,
        costQueue,
        rows: log.rows,
        gateRows: log.gates ?? [],
        loadRows: (log.events ?? []).filter((r) => r?.event === 'load'),
        fileRows: log.files ?? [],
        findings,
        observed: observedNow(),
        cap: cap.cap,
        statistics: stat,
        windowDays,
        plans: postCheck,
        // EFF-0b: the Efficiency block reads the flow and session rows and the same inputs as `ravenseat cost`
        // (cli/cost.mjs), so the board and the command give the same numbers.
        eventRows: log.events ?? [],
        sessionRows: sessions.rows,
        efficiency: {
          plans: flowPlans(),
          reviewerTypes: L.REVIEWER_TYPES,
          revertedCommits: ctx.revertedNow(),
          agentsBySession: (ids) =>
            ES.readAgentsBySession(TRANSCRIPTS_DIR(), ids, { client: require('../../lib/clients/index.js').currentHost() }),
        },
      });
      const from = Date.now() - windowDays * 86_400_000;
      out.cost.context.source = cap.source;
      // COST-SAME-1: the main sessions left out (another repo) and the ones counted without a readable transcript.
      out.cost.sessionsElsewhere = { other: sessions.other, unknown: sessions.unknown };
      // The tracks' compactions as before; the main sessions' (ST-DATA-1) apart, the orchestrator's among them.
      const inWin = (log.compacts ?? []).filter((c) => {
        const t = Date.parse(c.time ?? '');
        return Number.isFinite(t) && t >= from;
      });
      out.cost.context.compactions = inWin.filter((c) => c.scope !== 'session').length;
      const sessionCompacts = inWin.filter((c) => c.scope === 'session');
      out.cost.context.sessionCompactions = { count: sessionCompacts.length, orchestrator: sessionCompacts.filter((c) => c.orchestrator).length };
      // ST-INSIGHT-ROLES: cost per agent role, per model and per effort with the fix rounds, and the 1 h cache line.
      Object.assign(
        out.cost,
        rolesAndModels({
          events: usage(),
          rows: log.rows,
          queue: costQueue ?? queue,
          orchestrator: out.cost.orchestrator,
          from,
          to: Date.now() + 1,
          isReviewer: (t) => L.REVIEWER_TYPES.includes(t),
          agentModels: fresh.models,
        }),
      );
      // ST-INSIGHT-AUTONOMY: the automatic steps' outcomes and the owner's agreement with the recommendations.
      out.autonomy = autonomySection({
        readSteps: () => AL.readRows(ctx.FOLDER),
        decisions: log.decisions ?? [],
        decisionsError: log.error && log.error !== 'ENOENT' ? log.error : null,
        from,
        to: Date.now() + 1,
      });
      // ST-INSIGHT-HEALTH: the per-turn token check, the CI pass rate, the gate load, the compactions apart and the cost
      // with no task by reason.
      out.machine.turnCheck = turnSpikes(log.rows, { now: Date.now() });
      out.quality.ci = ciPassRate(log.events ?? [], { from, to: Date.now() + 1 });
      // STATS-QA-DATA-1: in the machine part, where the load lines belong; Quality keeps its copy until its card stops reading it.
      out.machine.gateLoad = gateLoad(log.gates ?? [], { from, calmFreePct: Number(fresh.loadGuard?.allSlotsFreeMemoryPct) });
      if (out.quality.gates) out.quality.gates.load = out.machine.gateLoad;
      out.cost.context.compactionSplit = compactionCounts(log.compacts ?? [], { from });
      const ids = new Set([...(queue?.tasks ?? []), ...(costQueue?.tasks ?? [])].map((o) => o?.id));
      out.cost.unlinked = unlinkedReasons(usage(), { from, to: Date.now() + 1, exists: (id) => ids.has(id) });
      // Which settings are on now, for the "Does this look bad?" lines (no figure, only the advice text).
      out.settings = { machineSampleMin: require('../../lib/machineSample.js').minutesFrom(fresh) };
      return out;
    } catch (e) {
      console.error(`the statistics sections failed: ${e?.message ?? e}`);
      return null;
    }
  }

  /** Dialog minutes per night (lib/dialogNights.js), or null when it fails (the card is then left out). */
  function boardDialogNights(queue, dialogs, nights = S.WINDOW_DAYS) {
    try {
      return DN.dialogNights(dialogs ?? [], { nightWindow: queue?.limits?.nightWindow, nights });
    } catch (e) {
      console.error(`the dialog nights failed: ${e?.message ?? e}`);
      return null;
    }
  }

  // ST-DATA-1: the changelog archive read (the large part of the join) is kept until the archive or the read start
  // changes; a failed read is kept the same way, so it is not tried again on every poll.
  const CA = require('../../lib/changelogArchive.js');
  let changelogRead = { key: null, value: null, error: null };
  function cachedReadSince(folder, opts) {
    const key = `${TA.signature(CA.archiveFile(folder))}|${opts.from}`;
    if (changelogRead.key !== key) {
      try {
        changelogRead = { key, value: CA.readSince(folder, opts), error: null };
      } catch (e) {
        changelogRead = { key, value: null, error: e };
      }
    }
    if (changelogRead.error) throw changelogRead.error;
    return changelogRead.value;
  }
  /** The rotated finding log month files next to findings.jsonl (their names and sizes), for the cache key. */
  const findingArchives = () => TA.archives(FINDINGS_FILE).map((a) => `${path.basename(a.file)}:${a.size}`).join(',');

  // ST-B: one cached result per window (7, 14 or 28 days; S.windowOf maps anything else to 14).
  let statCache = new Map();
  /**
   * The cache key of one window: every input the builder reads. plans.json is in it: a new finding with --cause changes
   * the right-first-time figure. So are the quota reading, the finding log and the settings files that set the context
   * cap. ST-DATA-1: and queue.config.json, the finding log's month files and the changelog archive. ST-INSIGHT-AUTONOMY:
   * and the autonomy log. STATS-INSTANT-1: the queue by its content (size and hash), not its mtime, so a write that
   * changes nothing (a touch, the same JSON again) never starts a rebuild.
   */
  function statKey(win) {
    const autoLog = path.join(ctx.FOLDER, AL.LOG_FILE);
    const extra = [ctx.PLAN_FILE, RATE_FILE, FINDINGS_FILE, CONFIG_FILE, autoLog, ...COMPACT_FILES.map((f) => f[1])].map(mtimeOf).join('|');
    // STATS-INSTANT-2: the time log by its signature (what timeLogRows keys on), never a parse of it: the key is taken
    // on the server's thread on every ask, and the rows are read where the build runs (the worker).
    return `${TA.signature(ctx.TIME_LOG)}|${contentStamp(ctx.FILE)}|${QARCH.cacheStamp(ctx.FOLDER)}|${extra}|${findingArchives()}|${TA.signature(CA.archiveFile(ctx.FOLDER))}|${TK.dayFor(new Date().toISOString())}|${JSON.stringify(clientReading.value)}|w${win}`;
  }

  /**
   * STATS-INSTANT-1: the builder in three steps, so a background build can let the server answer between them and a
   * part is ready as soon as the steps it needs are (STAT_PART_NEEDS). `g` collects what each step makes.
   */
  const STAT_STEP = {
    // The queues, the cap, the figures of lib/queueStatistics.js and the cheap cards (blockers, guards, dialog nights,
    // stuck weeks, forecast, prompts).
    core(g) {
      const log = timeLogRows();
      // With the archived tasks, so no figure changes when a task moves to the archive. ST-DATA-1: joined with the
      // archived changelog (a copy, never written), and without the unmeasured clients' tasks for the cost figures.
      const live = SF.readQueueOrEmpty(ctx.FILE);
      const withOld = QARCH.withArchive(live, ctx.FOLDER);
      const qs = statisticsQueues(withOld, {
        folder: ctx.FOLDER,
        read: (folder, q, o) => CA.statisticsQueue(folder, q, { ...o, read: cachedReadSince }),
      });
      const queue = qs.queue;
      // COST-SAME-1: one price rule and the CLI's main session filter for every cost figure of the page.
      qs.costQueue = require('../../lib/costEstimate.js').repricedQueue(qs.costQueue ?? queue, usage());
      const sessions = sessionsHere(log, g.win);
      // The context cap follows the compaction window (roadmap B13) instead of a fixed 300k.
      const cap = SX.compactWindow(COMPACT_FILES.map(([name, file]) => ({ name, settings: jsonOrNull(file) })));
      const stat = S.statistics(queue, log.rows, { cap: cap.cap, costQueue: qs.costQueue, activityRows: log.activity, sessionRows: sessions.rows.filter((r) => r?.event === 'session'), windowDays: g.win });
      Object.assign(g, { log, qs, queue, cap, stat, sessions });
      g.cards = {
        // "Blockers" (queueLogic.blockerSummary) and "Guard decisions" (lib/guardLog.js counts) over the page window
        // (ST-C-WINDOW-1), like the other cards.
        ...windowedBlockersAndGuards(queue, log.guards, { windowDays: g.win }),
        stuckWeeks: require('../../lib/stuckSweep.js').weeklyCounts(log.stuck ?? []), // JAM-9c: { "2026-W49": { delivered: 2 } }
        // AUTO-3b: dialog minutes per night of limits.nightWindow (lib/dialogNights.js); an error leaves the card out.
        dialogNights: boardDialogNights(queue, log.dialogs, g.win), // M19: one bar per night of the chosen window
        timeLogError: log.error,
        archiveUnread: FC.archiveUnread(live, withOld, ctx.FOLDER), // the figures are then without the archived tasks
        forecast: boardForecast(queue),
        // PERM-1B: permission prompts per hour of main-session work, over the same window as the other figures.
        prompts: boardPromptsOrNull([...(log.prompts ?? []), ...(log.events ?? [])], g.win),
      };
    },
    // The reworked sections (lib/statisticsSections.js; the largest step).
    sections(g) {
      g.sections = boardSections(g.queue, g.log, g.stat, g.cap, g.qs.costQueue, g.win, g.sessions);
    },
    // The flow figures (lib/eventStatistics.js and the reverted commits).
    flow(g) {
      // The slim gate rows too: "Gates run twice" (CI-1) reads their wait_sec and sha. Only event "gate": the flakyGate
      // rows in log.gates are already in log.events, and counting them twice would double the flaky figure.
      g.flow = boardFlow(g.queue, [...(g.log.events ?? []), ...(g.log.gates ?? []).filter((r) => r?.event === 'gate')], g.win);
    },
  };
  /** The whole answer from the steps (the same fields and order as before the split). */
  function statData(g) {
    const { stat, qs, cards } = g;
    return {
      ...stat,
      // ST-DATA-1: the tasks of a client that reports no token use, left out of the cost figures (a one-line note).
      notMeasured: { count: qs.notMeasured.length, line: qs.notMeasuredLine },
      changelogArchive: qs.archive,
      sections: g.sections,
      blockers: cards.blockers,
      guards: cards.guards,
      stuckWeeks: cards.stuckWeeks,
      dialogNights: cards.dialogNights,
      timeLogError: cards.timeLogError,
      ...(cards.archiveUnread ? { archiveUnread: true } : {}),
      forecast: cards.forecast,
      flow: g.flow,
      prompts: cards.prompts,
    };
  }
  const versionOf = (data) => crypto.createHash('sha1').update(JSON.stringify(data)).digest('hex').slice(0, 16);

  /** The whole statistics of one window, built now when the inputs changed (Settings, the state's budget, the old route). */
  function statistics(windowDays = S.WINDOW_DAYS) {
    const win = S.windowOf(windowDays);
    askClientQuota();
    const key = statKey(win);
    const cached = statCache.get(win);
    if (cached?.key === key) return cached;
    const seq = ++keySeq;
    const g = { win };
    for (const step of STAT_STEPS) STAT_STEP[step](g);
    return publishWhole(win, key, seq, statData(g));
  }
  /**
   * The number of the last key taken for a build. A build on older inputs can end after one on newer inputs
   * (statistics() runs while a background build does), so every kept answer carries the number of its key and an older
   * one never replaces a newer one.
   */
  let keySeq = 0;
  /** Keeps a whole answer (unless a newer one is kept) and its parts; returns its entry. */
  function publishWhole(win, key, seq, data, job = statJobs.get(win)) {
    const entry = { key, seq, version: versionOf(data), data };
    if (!(statCache.get(win)?.seq > seq)) statCache.set(win, entry);
    publishParts(win, key, seq, data, STAT_PARTS, job);
    return entry;
  }

  // ---- STATS-INSTANT-1: the Statistics view in parts, the last result served while a fresh one is built ------------
  /** Per window: the last answer of each part ({ key, version, data }). */
  let partStore = new Map();
  /** Per window: the background build that runs ({ key, waiters }), at most one per window. */
  let statJobs = new Map();
  /** Per window: when the last background build ended (ms), for the gap between two builds. */
  let lastBuilt = new Map();
  /**
   * Per window: the last background build that failed ({ key, error, at }), cleared by the next one that succeeds. While
   * it holds for the inputs of now, the last answer is served marked stale with the reason, never as "updating" forever;
   * after STAT_FAIL_TTL_MS the next ask builds again (the mark stays until that build succeeds).
   */
  let statFail = new Map();
  /** How long a failed build holds (ctx.STAT_FAIL_TTL_MS in tests). */
  const failTtl = () => (Number.isFinite(ctx.STAT_FAIL_TTL_MS) ? ctx.STAT_FAIL_TTL_MS : STAT_FAIL_TTL_MS);
  /** Counts the resets (demo mode switched the paths): a build started before one never publishes after it. */
  let statGen = 0;
  /** The least time between two background builds of one window while an older answer is served (a busy queue). */
  const refreshGap = () => (Number.isFinite(ctx.STAT_REFRESH_GAP_MS) ? ctx.STAT_REFRESH_GAP_MS : STAT_REFRESH_GAP_MS);

  /**
   * Keeps the parts in `names` of a whole or partial answer (never over a part from a newer key, `seq`) and hands the
   * kept ones to the requests that wait for them.
   */
  function publishParts(win, key, seq, data, names, job) {
    const store = partStore.get(win) ?? {};
    for (const name of names) {
      if (store[name]?.seq > seq) continue;
      const slice = statPart(data, name);
      store[name] = { key, seq, version: versionOf(slice), data: slice, at: Date.now() };
    }
    partStore.set(win, store);
    if (names.length === STAT_PARTS.length) statFail.delete(win);
    if (!job) return;
    job.waiters = job.waiters.filter((w) => {
      if (!names.includes(w.part)) return true;
      w.resolve(store[w.part]);
      return false;
    });
  }

  /**
   * A background build of one window: each step after a turn of the event loop, the parts published as they are ready.
   * `wait` (ms) holds the start back (the gap after the last build); the key is taken when it starts. While it is held,
   * job.wake() starts it at once: an ask with no older answer to show never waits for the gap.
   */
  function startJob(win, wait = 0) {
    const job = { waiters: [] };
    statJobs.set(win, job);
    const gen = statGen;
    const g = { win };
    const done = new Set();
    const dropped = new Error('the statistics were reset while they were built; ask again');
    job.done = (async () => {
      try {
        if (wait > 0)
          await new Promise((r) => {
            job.wake = r;
            setTimeout(r, wait).unref?.();
          });
        // A reader that answers at once (Codex: its own files) is in this build; a slow one gives the next build its answer.
        if (clientReading.pending) await Promise.race([clientReading.pending, new Promise((r) => setImmediate(r))]);
        if (gen !== statGen) throw dropped;
        const key = statKey(win);
        const seq = ++keySeq;
        job.key = key;
        // Nothing changed while the start was held back (or a whole build has it): every part is current already.
        if (STAT_PARTS.every((p) => partStore.get(win)?.[p]?.key === key)) return;
        // STATS-INSTANT-2: the steps run in the worker thread, so no poll waits on them (the server's thread only
        // receives the parts). Without a worker (STAT_WORKER false, or it cannot start) they run here as before.
        const w = theWorker();
        if (w) {
          const whole = statCache.get(win);
          if (whole?.key === key) {
            publishParts(win, key, seq, whole.data, STAT_PARTS, job);
            return;
          }
          let data;
          try {
            data = await buildInWorker(w, win, (doneSteps, partial) => {
              if (gen !== statGen) return;
              const ready = STAT_PARTS.filter((p) => STAT_PART_NEEDS[p].every((s) => doneSteps.includes(s)) && partStore.get(win)?.[p]?.key !== key);
              if (ready.length) publishParts(win, key, seq, partial, ready, job);
            });
          } catch (e) {
            throw gen !== statGen ? dropped : e;
          }
          if (gen !== statGen) throw dropped;
          publishWhole(win, key, seq, data, job);
          return;
        }
        for (const step of STAT_STEPS) {
          await new Promise((r) => setImmediate(r));
          if (gen !== statGen) throw dropped;
          // A build of the whole window meanwhile (statistics(), say for Settings) already has this key: use it.
          const whole = statCache.get(win);
          if (whole?.key === key) {
            publishParts(win, key, whole.seq, whole.data, STAT_PARTS, job);
            return;
          }
          STAT_STEP[step](g);
          done.add(step);
          const ready = STAT_PARTS.filter((p) => STAT_PART_NEEDS[p].every((s) => done.has(s)) && partStore.get(win)?.[p]?.key !== key);
          if (ready.length && done.size < STAT_STEPS.length) publishParts(win, key, seq, partialData(g), ready, job);
        }
        publishWhole(win, key, seq, statData(g), job);
      } catch (e) {
        // A build can fail before startJob returns; the ask that started it is in job.waiters one turn later.
        await null;
        // Kept for the window (not swallowed): the parts served from the last answer carry it until a build succeeds.
        if (gen === statGen && e !== dropped) statFail.set(win, { key: job.key ?? null, error: pageError(e), at: Date.now() });
        for (const w of job.waiters) w.reject(e);
        job.waiters = [];
      } finally {
        if (gen === statGen) {
          statJobs.delete(win);
          lastBuilt.set(win, Date.now());
          if (job.again) startJob(win, refreshGap());
        }
      }
    })();
    return job;
  }
  /** The answer so far (the steps not run yet leave their fields out; statPart only slices the parts that are ready). */
  function partialData(g) {
    return statData({ sections: null, flow: null, ...g });
  }

  // ---- STATS-INSTANT-2: the background build in a worker thread ----------------------------------------------------
  // The sections step held the server's thread for 2.4-3.8 s and the flow step for 1.2-2.6 s on this repo (18.12), and
  // neither splits into steps under 200 ms (one call each), so a background build runs them in one long-lived worker
  // (this same file, started with workerData.ravenseatStatisticsWorker; its own caches keep the time log's tail read).
  // The worker gets the paths of now with each build (demo mode switches them) and posts a partial answer after each step.
  // TIMELINE-HISTORY-1: the Timeline's range and backtest run in a second worker of the same kind, so a backtest of many
  // seconds never holds a Statistics build back, and giving it up never stops one.
  /** The workers by kind ({ worker, calls, fail }): none before the first build, after a reset or when it stopped. */
  const workers = { statistics: null, timeline: null };
  let callSeq = 0;
  /** The worker for a background build, started on first use; null when STAT_WORKER is false or it cannot start. */
  function theWorker(kind = 'statistics') {
    if (ctx.STAT_WORKER === false) return null;
    if (workers[kind]) return workers[kind];
    let worker;
    try {
      worker = new Worker(new URL(import.meta.url), { workerData: { ravenseatStatisticsWorker: true } });
    } catch (e) {
      const instead = kind === 'statistics' ? "building on the server's thread" : 'no likely range';
      console.error(`the ${kind} worker did not start, ${instead}: ${e?.message ?? e}`);
      return null;
    }
    worker.unref();
    const w = { worker, calls: new Map() };
    const settle = (id) => {
      const c = w.calls.get(id);
      w.calls.delete(id);
      if (!w.calls.size) worker.unref();
      return c;
    };
    worker.on('message', (m) => {
      if (m?.type === 'part') return w.calls.get(m.id)?.onPart(m.done, m.data);
      const c = settle(m?.id);
      if (!c) return;
      if (m.type === 'done') c.resolve(m.data);
      else c.reject(Object.assign(new Error(m.error?.message ?? 'the statistics build failed'), m.error?.code ? { code: m.error.code } : {}));
    });
    // A worker that fails or stops (a reset terminates it) fails its builds; the next build starts a new one.
    const fail = (e) => {
      if (workers[kind] === w) workers[kind] = null;
      for (const id of [...w.calls.keys()]) settle(id).reject(e);
    };
    w.fail = fail;
    worker.on('error', fail);
    worker.on('exit', (code) => fail(new Error(`the ${kind} worker stopped (exit ${code})`)));
    workers[kind] = w;
    return w;
  }
  /** What the worker needs for one build: the paths of now and where the reverted commits come from. */
  function workerInput() {
    // The server's git root and base: the worker reads the reverted commits itself (a git log, at most once a minute).
    // Without them (a test's context) the commits are asked here and passed along.
    const git = !ctx.demoOn && typeof ctx.BASE === 'string' && typeof REAL?.GIT_ROOT === 'string' ? { root: REAL.GIT_ROOT, base: ctx.BASE } : null;
    return {
      ROOT,
      REAL_FOLDER: REAL?.FOLDER ?? null,
      MAIN_TREE: ctx.MAIN_TREE,
      FOLDER: ctx.FOLDER,
      FILE: ctx.FILE,
      PLAN_FILE: ctx.PLAN_FILE,
      SOURCE_ROOT: ctx.SOURCE_ROOT,
      TIME_LOG: ctx.TIME_LOG,
      clientReading: clientReading.value,
      git,
      reverted: git ? null : [...(ctx.revertedNow?.() ?? [])],
    };
  }
  /** One build of a window in the worker: resolves with the whole answer; `onPart(doneSteps, partial)` after each step. */
  const buildInWorker = (w, win, onPart) => askWorker(w, { win, input: workerInput() }, onPart);
  /** One message to a worker: resolves with its answer, rejects when it fails or stops. */
  function askWorker(w, message, onPart = () => {}) {
    const id = ++callSeq;
    return new Promise((resolve, reject) => {
      w.calls.set(id, { onPart, resolve, reject });
      w.worker.ref();
      w.worker.postMessage({ id, ...message });
    });
  }
  /** The steps of one window, one after the other (the worker's build): `onStep(doneSteps, partial)` after all but the last. */
  function buildWindow(windowDays, onStep = () => {}) {
    const g = { win: S.windowOf(windowDays) };
    const done = [];
    for (const step of STAT_STEPS) {
      STAT_STEP[step](g);
      done.push(step);
      if (done.length < STAT_STEPS.length) onStep(done.slice(), partialData(g));
    }
    return statData(g);
  }

  /**
   * The last answer of one part, whatever inputs it was built on, or null when none was built yet; either way a fresh
   * build is started in the background when the inputs changed (statisticsPart). For the state poll's daily budget: it
   * never waits for a build (STATS-INSTANT-2).
   */
  function statisticsLast(windowDays = S.WINDOW_DAYS, part = 'cost') {
    let now;
    try {
      now = statisticsPart(windowDays, part);
    } catch (e) {
      console.error(`the statistics refresh failed: ${e?.message ?? e}`);
      now = null;
    }
    if (now && typeof now.then !== 'function') return now;
    now?.catch?.(() => {}); // error-ignored: the failure is kept in statFail and shown on the Statistics tab
    const have = partStore.get(S.windowOf(windowDays))?.[part];
    return have ? { version: have.version, data: have.data, updating: true } : null;
  }
  let warmed = false;
  /** Builds the default window once in the background, `ms` after the first call (the board's first state). */
  function statisticsWarm(ms = 3000) {
    if (warmed) return;
    warmed = true;
    setTimeout(() => statisticsLast(), ms).unref?.();
  }

  /**
   * One part of a window's statistics for GET /api/statistics?part=: { version, data, updating, stale? }, or a promise of it
   * when nothing was built yet. With a current answer: that one. With an older one: that one at once (updating: true)
   * while a fresh build runs in the background, so a poll never waits for a rebuild.
   */
  function statisticsPart(windowDays = S.WINDOW_DAYS, part = 'summary') {
    if (!STAT_PARTS.includes(part)) throw new Error(`no statistics part "${part}"`);
    const win = S.windowOf(windowDays);
    askClientQuota();
    const key = statKey(win);
    const have = partStore.get(win)?.[part];
    if (have?.key === key) return { version: have.version, data: have.data, updating: false };
    let job = statJobs.get(win);
    // A build runs for older inputs (they changed while it ran): one more build follows it, so the change is not left
    // waiting for the next poll.
    if (job?.key && job.key !== key) job.again = true;
    // The last build failed on these very inputs: no new build before failTtl (it would mostly fail the same way, behind
    // an "updating" mark). The last answer is served marked stale with the reason; without one the ask fails at once.
    // Any change in the inputs (a fixed queue.json, a new day) builds again.
    const fail = statFail.get(win)?.key === key ? statFail.get(win) : null;
    const stale = fail && have ? { stale: { error: fail.error, since: new Date(have.at).toISOString() } } : {};
    if (fail && !job && Date.now() - fail.at < failTtl()) {
      if (!have) return Promise.reject(new Error(fail.error));
      return { version: have.version, data: have.data, updating: false, ...stale };
    }
    if (have) {
      // A busy queue changes the inputs all the time: a new build starts at most once per gap (held back, not skipped).
      if (!job) startJob(win, Math.max(0, refreshGap() - (Date.now() - (lastBuilt.get(win) ?? 0))));
      return { version: have.version, data: have.data, updating: true, ...stale };
    }
    job ??= startJob(win);
    job.wake?.();
    return new Promise((resolve, reject) => job.waiters.push({ part, resolve, reject })).then((p) => ({
      version: p.version,
      data: p.data,
      updating: false,
    }));
  }
  /** For tests and the timing script: resolves when no background build runs any more. */
  async function statisticsSettled() {
    while (statJobs.size) await Promise.all([...statJobs.values()].map((j) => j.done));
  }

  // ---- The Timeline tab (roadmap TIDSLINJE T-A; lib/queueTimeline.js) ------------------------------------------------
  // Read-only: the queue is played forward on a copy (queueSchedule.js) and nothing is written. One payload is kept per
  // key (the mtime and size of the queue and every archive file, the settings and the minute), so the polls of an open tab do not
  // play it again. The queue is read with its archive: done tasks move there after a day, and the lengths and the past
  // days need all of them.
  //
  // BOARD-LAZY-LOAD-1: measured on this repo (19.12, 1.3 MB queue.json) the whole payload took 11.4 s cold: the band
  // (scheduleUncertainty.uncertainty) about 6 s and the backtest 3.5 to 6 s, the schedule and the rows under 0.2 s. So
  // GET /api/schedule?part= sends three parts (QT.TIMELINE_PARTS): "bars" (what the first paint needs), then "band" and
  // "backtest". The two slow ones are counted in the worker (theWorker 'timeline'), never on the server's thread, and answer
  // from their last result at once ("updating") while a fresh one is built at most once per BAND_MINUTES. Without ?part=
  // the whole payload, with a line in their place until they are counted.
  let scheduleInput = { key: null, value: null };
  /** The Timeline's clock: now(), and later(fn, ms), which gives the function that calls it off. A test passes its own. */
  const clock = ctx.CLOCK ?? {
    now: () => Date.now(),
    later(fn, ms) {
      const timer = setTimeout(fn, ms);
      timer.unref?.();
      return () => clearTimeout(timer);
    },
  };
  /**
   * The inputs of every part: the settings, the queue's stamp, the moment, the minute key, the queue and its caps (read
   * once per key). { off: true, settings } while board.timeline is off (nothing is read).
   */
  function scheduleBase() {
    const settings = KK.boardTimeline(KK.config({ fresh: true }));
    if (!settings.on) return { off: true, settings };
    const stamp = `${fileStamp(ctx.FILE)}|${QARCH.cacheStamp(ctx.FOLDER)}`;
    const now = clock.now();
    const key = QT.cacheKey({ queueStamp: stamp, settings, now });
    if (scheduleInput.key !== key) {
      const { queue, note } = joinedQueue(stamp);
      scheduleInput = { key, value: { settings, stamp, now, key, queue, note, caps: scheduleCaps(queue) } };
    }
    return scheduleInput.value;
  }
  /** "mtime:size" of a file, 'none' without one (a queue file that is broken fails with its own error when it is read). */
  function fileStamp(file) {
    try {
      const st = fs.statSync(file);
      return `${st.mtimeMs}:${st.size}`;
    } catch {
      return 'none';
    }
  }
  /** The queue with its archive and the line about an unreadable one, read again only when one of the files changed. */
  let joined = { stamp: null, value: null };
  function joinedQueue(stamp) {
    if (joined.stamp === stamp) return joined.value;
    const value = UNC.withHistory(SF.readQueueOrEmpty(ctx.FILE), ctx.FOLDER);
    // An archive that could not be read is tried again (a lock passes without a new stamp).
    joined = { stamp: value.note ? null : stamp, value };
    return value;
  }
  // T-C: the band is played up to 200 times (lib/scheduleUncertainty.js runsFor caps it by the open tasks), so it is
  // kept per stamp and BAND_MINUTES instead of per minute; the backtest only reads the past, so it is kept per UTC
  // day and the number of done tasks.
  const SLOW_KEY = {
    band: (b) => JSON.stringify([b.stamp, b.caps, Math.floor(b.now / (BAND_MINUTES * 60_000))]),
    backtest: (b) => {
      const tasks = b.queue.tasks ?? [];
      return JSON.stringify([Math.floor(b.now / 86_400_000), tasks.filter((o) => o?.status === 'done').length, tasks.length]);
    },
  };
  /** The bars: the schedule, the ran part, the projects and titles, the stops (no band, no backtest). */
  function scheduleBars(b) {
    if (barsCache.key !== b.key) {
      const data = { enabled: true, settings: b.settings, version: b.key, ...QT.timelineData(b.queue, { now: b.now, ...b.caps }) };
      // The archived tasks count in the lengths; their titles are only sent for the ones drawn (the ran part).
      const drawn = new Set(data.ran.map((r) => r.id));
      for (const o of b.queue.tasks ?? []) {
        if (!o?.archived || drawn.has(o.id)) continue;
        delete data.titles[o.id];
        delete data.projects[o.id];
      }
      if (b.note) data.schedule.precision = `${b.note} ${data.schedule.precision}`;
      barsCache = { key: b.key, data };
    }
    return barsCache.data;
  }
  /**
   * Per slow part: the last answer (have: { key, data, at }), the build that runs (job), what calls off the one held back
   * (timer) and the last failure (fail).
   */
  const freshSlow = () => Object.fromEntries(SLOW_PARTS.map((p) => [p, { have: null, job: null, timer: null, fail: null }]));
  let slow = freshSlow();
  /** Settled when the worker is free: the slow parts run one at a time. */
  let slowTurn = Promise.resolve();
  /**
   * One slow part in the worker, when it is its turn. The worker has one thread, so a part sent while the other is counted
   * would only wait there, with its time limit running, and be stopped with the other one.
   */
  async function countSlow(name, b) {
    const input = { FILE: ctx.FILE, FOLDER: ctx.FOLDER, now: b.now, caps: b.caps };
    if (ctx.STAT_WORKER === false) return timelinePart(name, input);
    const mine = slow;
    const run = slowTurn.then(() => {
      // A reset came first (demo mode): the paths are old, and the answer would be dropped.
      if (slow !== mine) throw new Error('the board changed its queue');
      return countInWorker(name, input);
    });
    slowTurn = run.catch(() => {}); // error-ignored: the caller of countSlow gets it
    return run;
  }
  /** The part counted in the worker, given up (and the worker stopped) SCHEDULE_TIMEOUT_MS after it was sent there. */
  async function countInWorker(name, input) {
    const w = theWorker('timeline');
    // Never here instead: it would hold every other request for as long as it takes.
    if (!w) throw new Error('the timeline worker did not start');
    const limit = Number.isFinite(ctx.SCHEDULE_TIMEOUT_MS) ? ctx.SCHEDULE_TIMEOUT_MS : SCHEDULE_TIMEOUT_MS;
    const callOff = clock.later(() => {
      w.fail(new Error(`it took more than ${Math.round(limit / 1000)} s and was stopped`));
      w.worker.terminate().catch(() => {}); // error-ignored: its builds are failed already
    }, limit);
    try {
      return await askWorker(w, { timeline: name, input });
    } finally {
      callOff();
    }
  }
  /** Starts the build of a slow part (or gives the one that runs): it resolves with the kept answer. */
  function buildSlow(name, b) {
    const st = slow[name];
    st.job ??= (async () => {
      try {
        const key = SLOW_KEY[name](b);
        const data = await countSlow(name, b);
        // Another `slow` since a reset: this one is dropped with its answer.
        st.have = { key, data, at: clock.now() };
        st.fail = null;
        return st.have;
      } catch (e) {
        st.fail = { error: pageError(e), at: clock.now() };
        throw new Error(st.fail.error);
      } finally {
        st.job = null;
      }
    })();
    return st.job;
  }
  /**
   * A slow part for ?part=: the current one; else the last one at once (updating) while a fresh one is built in the
   * background, at most once per BAND_MINUTES; the first ask waits for the worker (a promise). A build that failed or
   * timed out refuses the part with the reason for BAND_MINUTES, so the Timeline is drawn without a fresh range and says
   * why, and a build that keeps timing out never runs all the time.
   */
  function slowPart(name, b) {
    const st = slow[name];
    const field = name === 'band' ? 'uncertainty' : 'backtest';
    const answer = (c, updating = false) => ({ version: c.key, data: { [field]: c.data }, updating });
    if (st.have?.key === SLOW_KEY[name](b)) return answer(st.have);
    const gap = BAND_MINUTES * 60_000;
    if (st.fail && !st.job && clock.now() - st.fail.at < gap) return Promise.reject(new Error(st.fail.error));
    if (!st.have) return buildSlow(name, b).then((c) => answer(c));
    if (!st.job && !st.timer) {
      st.timer = clock.later(() => {
        st.timer = null;
        try {
          const fresh = scheduleBase();
          if (!fresh.off) buildSlow(name, fresh).catch(() => {}); // error-ignored: kept in st.fail and said on the next ask
        } catch (e) {
          st.fail = { error: pageError(e), at: clock.now() };
        }
      }, Math.max(0, gap - (clock.now() - st.have.at)));
    }
    return answer(st.have, true);
  }
  /**
   * One part of GET /api/schedule?part=bars|band|backtest: { version, data, updating }, or a promise of it. With board.timeline off
   * every part is { enabled: false } with the version "off".
   */
  function schedulePart(part) {
    if (!QT.TIMELINE_PARTS.includes(part)) throw new Error(`no timeline part "${part}"`);
    const b = scheduleBase();
    if (b.off) return { version: 'off', data: { enabled: false, settings: b.settings, version: 'off' }, updating: false };
    if (part === 'bars') return { version: b.key, data: scheduleBars(b), updating: false };
    return slowPart(part, b);
  }
  /**
   * The payload of GET /api/schedule; with board.timeline off only { enabled: false } (nothing is read). It never waits
   * for the slow parts: the last ones, or a line in their place while they are counted (the board asks for the parts).
   */
  function scheduleData() {
    const b = scheduleBase();
    if (b.off) return { enabled: false, settings: b.settings, version: 'off' };
    const last = (name, none) => {
      const p = slowPart(name, b);
      if (typeof p.then !== 'function') return Object.values(p.data)[0];
      p.catch(() => {}); // error-ignored: kept in slow[name].fail, read on the next line
      const text = slow[name].fail && !slow[name].job ? `could not be worked out: ${slow[name].fail.error}` : 'is being worked out; ask again in a minute';
      return slow[name].have?.data ?? none(text);
    };
    return {
      ...scheduleBars(b),
      uncertainty: last('band', (text) => ({ enough: false, reason: `The likely range ${text}.`, steps: [], whole: null, forecast: null, agree: { ok: true, text: null } })),
      backtest: last('backtest', (text) => ({ enough: false, text: `The backtest ${text}.` })),
    };
  }
  /** T-C: how long the band is kept (minutes), the least time between two builds of a slow part. */
  const BAND_MINUTES = 5;
  // The "Since you left" window when the board has not picked one (the seen mark; 24 h without one).
  const SINCE_DEFAULT = 'last-seen';
  let barsCache = { key: null, data: null };

  /**
   * The caps the plan is played with: the same as cli/schedule.mjs. A forecast or a measurement that fails never stops
   * the tab or a preview (no cap then). Used by the Timeline (scheduleData) and by a drop's preview (T-B, planEffect).
   */
  function scheduleCaps(queue) {
    let quotaSlots = null;
    try {
      const running = (queue.tasks ?? []).filter((o) => o.status === 'running').length;
      quotaSlots = SCHED.quotaSlotsFrom(KAP.forecast({ queue, events: usage(), observed: RL.forHost(jsonOrNull(RATE_FILE), { folder: path.dirname(RATE_FILE) }) }), running);
    } catch {
      quotaSlots = null;
    }
    let loadSlots = null;
    try {
      const ls = L.loadSlotsFor(queue, LOADS.measure({ cpu: false }));
      loadSlots = ls.active ? ls.slots : null;
    } catch {
      loadSlots = null;
    }
    return { quotaSlots, loadSlots };
  }

  /**
   * T-B: what a Timeline drop does to the plan, in words ({ sentence, parts }), for a dry run that asked for it
   * (plan_effect: true). `copy` is the queue as the drop would leave it; both get the archived tasks, so the preview
   * plays the same lengths as the Timeline. A failure gives null: the preview then shows the
   * dry run without the sentence, it never stops the drop.
   */
  function planEffectOf(queue, copy, moved = []) {
    try {
      const full = UNC.withHistory(queue, ctx.FOLDER).queue;
      const live = new Set((copy?.tasks ?? []).map((o) => String(o?.id)));
      const archived = (full.tasks ?? []).filter((o) => o?.archived && !live.has(String(o.id)));
      const after = { ...copy, question: full.question, resolutions: full.resolutions, tasks: [...(copy?.tasks ?? []), ...archived] };
      return QT.planEffect(full, after, { now: Date.now(), ...scheduleCaps(full), moved });
    } catch {
      return null;
    }
  }

  // ---- "Since you left" (roadmap 3e AW-2, AW-3, AW-8; lib/awaySummary.js) ---------------------------------------------
  /**
   * The band at the top of Decisions: the window (the board's choice, else last-seen), the summary on the queue with its
   * archive and the time log rows the cache already keeps, and "Decided" for the same window. `from` is the start the
   * board opened with, so the window stays put for the visit while the seen mark moves.
   */
  function sinceData({ choice = null, from = null } = {}) {
    const fresh = KK.config({ fresh: true });
    const now = Date.now();
    const seen = SEEN.readSeen(ctx.FOLDER);
    const w = AWAY.resolveWindow({ choice: choice ?? SINCE_DEFAULT, seen, from, now });
    // Decided for you carries a delivery's door and blast radius; hidden while mergeDanger.show is off (lib/doorShow.js).
    const queue = DOOR.hideStored(QARCH.withArchive(SF.readQueueOrEmpty(ctx.FILE), ctx.FOLDER), fresh);
    const log = timeLogRows();
    // What waits on the owner now: the same count as "Waiting on you" (null when the state could not be built).
    let waiting = null;
    try {
      waiting = ctx.state().data?.inbox?.count ?? null;
    } catch {
      waiting = null;
    }
    return {
      on: true,
      default_choice: SINCE_DEFAULT,
      seen,
      window: { ...w, text: AWAY.windowText(w) },
      summary: AWAY.awaySummary({ queue, rows: [...(log.events ?? []), ...(log.redGates ?? [])], from: w.from, to: w.to, waiting }),
      decided: DEC.decidedToday(queue, { now, from: w.from }),
      decided_for_you: DEC.decidedForYou(queue, { now, from: w.from }),
    };
  }

  return {
    historyFor,
    usage,
    timeLogRows,
    boardForecast,
    statistics,
    statisticsPart,
    statisticsSettled,
    statisticsLast,
    statisticsWarm,
    buildWindow,
    scheduleData,
    schedulePart,
    planEffectOf,
    sinceData,
    /** Every cache of this module back to its start value (demo mode switched the paths behind them). */
    resetStatistics() {
      usageCache = { key: null, list: [] };
      clientReading = { host: null, at: 0, value: null, pending: null };
      logCache = { key: null, rows: [], events: [], error: null };
      statCache = new Map();
      // STATS-INSTANT-1: the parts too; a background build still running publishes into its own (dropped) job.
      partStore = new Map();
      statJobs = new Map();
      statGen++;
      lastBuilt = new Map();
      statFail = new Map();
      // STATS-INSTANT-2: a worker may still build on the old paths; it is stopped and the next build starts a new one.
      for (const kind of Object.keys(workers)) {
        const w = workers[kind];
        workers[kind] = null;
        w?.worker.terminate().catch(() => {}); // error-ignored: its builds are failed by the exit handler
      }
      scheduleInput = { key: null, value: null };
      joined = { stamp: null, value: null };
      barsCache = { key: null, data: null };
      for (const st of Object.values(slow)) st.timer?.();
      slow = freshSlow();
      slowTurn = Promise.resolve();
    },
  };
}

// ---- STATS-INSTANT-2: this file as the statistics worker (statisticsData theWorker) ---------------------------------
// One builder per set of paths (a demo switch gives a new one), kept between builds so its caches (the time log's tail
// read, the changelog archive) hold. Each message { id, win, input } is answered with { type: 'part' } after each step
// but the last, then { type: 'done', data } or { type: 'error', error: { message, code } }. A message { id, timeline,
// input } is one slow part of the Timeline (timelinePart), answered with 'done' or 'error'.
if (!isMainThread && workerData?.ravenseatStatisticsWorker && parentPort) {
  const G = require('../../lib/queueGit.js');
  let builder = { key: null, sd: null };
  let reverted = new Set();
  let clientReading = null;
  let gitRead = { key: null, time: 0, commits: new Set() };
  /** The reverted commits on the base: read here at most once a minute (as tracks.mjs revertedNow), or as passed. */
  const revertedOf = (input) => {
    if (!input.git) return new Set(input.reverted ?? []);
    const key = `${input.git.root}|${input.git.base}`;
    if (gitRead.key !== key || Date.now() - gitRead.time > 60_000)
      gitRead = { key, time: Date.now(), commits: ES.revertedCommitsIn(G.makeGit(input.git.root)(['log', input.git.base, '--grep=This reverts commit', '--format=%B'])) };
    return gitRead.commits;
  };
  parentPort.on('message', (m) => {
    try {
      const input = m.input;
      if (m.timeline) {
        parentPort.postMessage({ id: m.id, type: 'done', data: timelinePart(m.timeline, input) });
        return;
      }
      reverted = revertedOf(input);
      clientReading = input.clientReading ?? null;
      const key = JSON.stringify([input.ROOT, input.REAL_FOLDER, input.MAIN_TREE, input.FOLDER, input.FILE, input.PLAN_FILE, input.SOURCE_ROOT, input.TIME_LOG]);
      if (builder.key !== key)
        builder = {
          key,
          sd: statisticsData({
            ROOT: input.ROOT,
            REAL: { FOLDER: input.REAL_FOLDER },
            MAIN_TREE: input.MAIN_TREE,
            FOLDER: input.FOLDER,
            FILE: input.FILE,
            PLAN_FILE: input.PLAN_FILE,
            SOURCE_ROOT: input.SOURCE_ROOT,
            TIME_LOG: input.TIME_LOG,
            demoOn: false,
            STAT_WORKER: false,
            revertedNow: () => reverted,
            clientReadingNow: () => clientReading,
          }),
        };
      const data = builder.sd.buildWindow(m.win, (done, partial) => parentPort.postMessage({ id: m.id, type: 'part', done, data: partial }));
      parentPort.postMessage({ id: m.id, type: 'done', data });
    } catch (e) {
      parentPort.postMessage({ id: m.id, type: 'error', error: { message: String(e?.message ?? e), code: e?.code ?? null } });
    }
  });
}
