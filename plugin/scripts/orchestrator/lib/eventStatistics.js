// =============================================================
// eventStatistics.js: the views on the flow, load and session rows (lib/eventRows.js): the orchestration overhead,
// the flow figures (first-pass rate, fix rounds, merge conflicts, base red, pushes, triage), the quality figures
// (right first time, post-merge defects, owner interventions, reviewer hit rate, inflow by source) and when parallelism
// was limited by the load, and the main session's permission prompts per hour of main-session work (PERM-1).
//
// Pure functions on the time log rows (timeCost.readRows), the usage events (timeCost.usageEvents) and the queue,
// apart from readAgentsBySession (one readdir per session, through the client adapter's transcripts). Used by cli/cost.mjs (ravenseat cost, ravenseat limit) and
// queue-board.mjs (the Statistics tab).
//
// THE ORCHESTRATION OVERHEAD (orchestrationOverhead): the main sessions' cost comes from the status line payload
// (cost.total_cost_usd), which is cumulative per session id. Per session the readings are taken in time order and each
// reading adds its growth over the highest reading so far (counterStep: a fall to a quarter of that mark or less means
// the counter started over and adds its whole value; a smaller dip adds nothing). The growth of the readings inside
// [from, to) is the session's cost in the window, so a
// session that runs across the window's start counts only its part. The session total in Claude Code counts the
// session's own requests and, as far as we know (not verified against the source), the subagents it started too:
// so the subagents the session started (their transcripts are in <projects>/<session>/subagents/, the same files the
// time log is made from) are subtracted with their usage in the window, and what is left is the main conversation
// itself. A session whose rows carry `own_usd` (its own transcript's cost, no subagents; hook-time.mjs writes it) uses
// that instead (ownCosts): the subtraction above missed subagents without a usage event in the window and so counted
// their spend twice (once in the tracks, once here). "Orchestration overhead" is that net figure for the sessions bound as the orchestrator (orchestrator.json);
// other main sessions (the owner's own) are shown apart. It is divided by the same merged changes as the headline
// USD per merged change (lib/costEstimate.js perMergedChange) and shown as a share of track cost + overhead, so it is
// never folded into the track figure and never hides it.
//
// THE QUALITY FIGURES (part of flowStatistics, from data that already exists; old tasks without a field count as
// "nothing recorded", never as an error):
//   rightFirstTime: a merged task (the same tasks as firstPass) is right first time when it had 0 fix rounds, no QA
//     deviation (qa_status deviation or a qa_note), was not reopened (a changelog change of its status away from done),
//     and has no post-merge defect. A post-merge defect is a reverted merge (git says "This reverts commit <merge_commit>",
//     or the task was cancelled after it merged: those count among the merged here), a fix task that names it (`fixes`, or `qa_original` for the
//     QA fix chain; a base gate fix task names the task that made the base red) or a finding whose `finding.causes`
//     names it (`ravenseat finding --cause <id>`). Owner interventions are the changelog entries by owner or theBoard that
//     change the task between its start (started, otherwise picked_at) and done. The changelog keeps the last 50
//     entries, so a task started before the oldest kept entry is "unknown" for interventions (when entries fell out).
//     ST-DATA-1: the board and `ravenseat cost` pass a queue joined with the archived changelog of the window
//     (lib/changelogArchive.js statisticsQueue); its `changelog_from` says from when the join is complete, so a task
//     started after it is known. The reopens, ownerTouched and the longest stretch read the same joined changelog.
//     byClass: merged, right and fix rounds per class (only classes with a merged task). reasons: the missed tasks per
//     reason; a task counts under each reason it has, and a revert counts as reverted only, not also as a defect there.
//   reviewers: per reviewer type, over the tasks done in the window with a cost measurement (cost.agents, saved at
//     set done): runs, runs whose FINDINGS line had H+M+L > 0, runs with no FINDINGS line recorded, the fix rounds the
//     attributed to the type (reviewersOfRound: `resumed[].from` from `ravenseat resume --from`, else for a round with
//     cause review-H/M the reviewers of the task's H and M review items open at the round), and the dismissed ones (runs
//     with findings minus attributed fixes, never below 0). A type with REVIEWER_HINT_RUNS runs or more and no fix gets
//     a hint, but only when at least ATTRIBUTED_SHARE of the window's review fix rounds name a reviewer; otherwise one
//     "not measured" line stands in its place (every type would look useless).
//   autonomy: how far the queue got without the owner.
//     verified_per_intervention = the verified merged tasks (right first time, or every defect fixed: each fix task
//       done, no QA deviation open) divided by the owner interventions above; null ("no interventions") when 0.
//     longest_stretch_h = the longest period in the window when work ran with no owner action: work runs while some
//       task is between its start (started, otherwise picked_at) and its done (otherwise delivered; still open = the
//       window's end), so a time when nothing ran (all work waiting, on an owner question or otherwise) ends a stretch;
//       an owner action cuts it. Owner actions: changelog entries and undos by owner or theBoard, resolutions by
//       owner or theBoard, approvals not made by the auto-accept, qa ok not by auto, a QA deviation (the QA fix task's
//       added_at) and tasks the owner added. Old tasks without a start add no work time.
//     corrected = the failures on the tasks done in the window that ended green with no owner action on that task:
//       fix rounds from review (resumed reason fix), red done commands (fix rounds with from done_when, written by
//       ravenseat receive and ravenseat merge) and base red fix tasks (added_by base gate). An owner action on the task: an owner
//       changelog entry that changes it, a QA deviation on it, or an owner answer to its fix-round cap question.
//   inflow: the tasks added in the window by source (fix tasks, tasks from a finding via its plan entry = triage,
//     agent proposals, the owner, other = the orchestrator or unknown), and added versus done for the last
//     INFLOW_WEEKS whole weeks before the window's end; a hint when more came in than went out in each of them.
//
// Tested in lib/__tests__/eventStatistics.test.ts.
// =============================================================
'use strict';

const { isAgentSource } = require('./logic/questions.js');
const { CLASSES } = require('./logic/base.js');

const DAY_MS = 86_400_000;
/** The `by` values that mean the owner (the board writes theBoard for edits and owner for answers; lib/ownerWait.js). */
const OWNER_BY = new Set(['owner', 'theBoard']);
/** The id prefix of the plan entries `ravenseat finding` creates (lib/queueFindings.js). */
const FINDING_PREFIX = 'PL-FINDING-';
/** A reviewer type with at least this many runs and no fix round gets the hint. */
const REVIEWER_HINT_RUNS = 10;
/** The "0 fixes" hint needs at least this share of the window's review fix rounds to name their reviewer (B3). */
const ATTRIBUTED_SHARE = 0.5;
/** Inflow above outflow this many whole weeks in a row gives the hint. */
const INFLOW_WEEKS = 3;
/** The right-first-time class row for a task without a known class. */
const NO_CLASS = '?';
/** The `--from` value ravenseat receiveand ravenseat merge pass for a fix round after a red done command (not a reviewer). */
const DONE_WHEN = 'done_when';
/** The inflow sources, in the order they are shown. */
const INFLOW_SOURCES = ['owner', 'agent', 'fix', 'triage', 'other'];
const round1 = (x) => Math.round(x * 10) / 10;
const round2 = (x) => Math.round(x * 100) / 100;
const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);

/** Rows of one event in [from, to), sorted by time. */
function rowsOf(rows, event, from, to) {
  return (rows ?? [])
    .filter((r) => r?.event === event)
    .map((r) => ({ r, t: Date.parse(r.time ?? '') }))
    .filter((x) => Number.isFinite(x.t) && x.t >= from && x.t < to)
    .sort((x, y) => x.t - y.t)
    .map((x) => x.r);
}

function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// ---- Session cost ------------------------------------------------------------------------------------------------

/**
 * A reading at or below this share of the session's high-water mark is a new count (the counter started over); a smaller
 * dip is noise (STATS-MEASURE-1, B1: same-time rows 395.51 then 395.10, a dip at a compaction, 620.72 then 333.41)
 * and adds nothing.
 */
const RESET_SHARE = 0.25;

/**
 * One cumulative reading against the session's high-water mark so far, the one rule for sessionCosts, ownCosts and
 * costMeasures.orchestratorSplit. A rise adds its growth over the mark; a fall to RESET_SHARE of the mark or less is a
 * reset (adds the new value, which becomes the mark); any other dip adds 0 and keeps the mark. Before, every dip
 * counted as a reset and added the whole cumulative value again (f5e1ce94: 4021.59 against a true 1222.56).
 * @param {number} hwm the highest reading since the last reset (0 at the start)
 * @param {number} value the reading
 * @returns {{ growth: number, reset: boolean, hwm: number }}
 */
function counterStep(hwm, value) {
  if (value >= hwm) return { growth: value - hwm, reset: false, hwm: value };
  if (value <= hwm * RESET_SHARE) return { growth: value, reset: true, hwm: value };
  return { growth: 0, reset: false, hwm };
}

/**
 * The cost per main session in [from, to) from the cumulative `session` rows (see the header).
 * @returns {{ session_id: string, usd: number, orchestrator: boolean, readings: number, last_usd: number }[]}
 *   orchestrator = any row of the session says so; sessions without growth in the window are left out
 */
function sessionCosts(rows, { from = -Infinity, to = Infinity } = {}) {
  const per = new Map();
  for (const r of rows ?? []) {
    if (r?.event !== 'session' || !r.session_id || num(r.usd) == null) continue;
    const t = Date.parse(r.time ?? '');
    if (!Number.isFinite(t)) continue;
    if (!per.has(r.session_id)) per.set(r.session_id, []);
    per.get(r.session_id).push({ t, usd: r.usd, orchestrator: r.orchestrator === true });
  }
  const out = [];
  for (const [id, list] of per) {
    // Same-time rows in rising order, so a tie never reads as a dip (STATS-MEASURE-1).
    list.sort((a, b) => a.t - b.t || a.usd - b.usd);
    let hwm = 0;
    let usd = 0;
    let readings = 0;
    for (const x of list) {
      const step = counterStep(hwm, x.usd);
      if (x.t >= from && x.t < to) {
        usd += step.growth;
        readings += 1;
      }
      hwm = step.hwm;
    }
    if (!readings) continue;
    out.push({
      session_id: id,
      usd: round2(usd),
      orchestrator: list.some((x) => x.orchestrator),
      readings,
      last_usd: list[list.length - 1].usd,
    });
  }
  return out.sort((a, b) => b.usd - a.usd);
}

/**
 * The sessions' own cost in [from, to) from the `own_usd` column (the session's own transcript, no subagents; lib/eventRows.js
 * usage columns), as costMeasures.orchestratorSplit reads it: cumulative per session, ordered by `usage_at` (else
 * time), the growth of the readings in the window by counterStep (a reset adds its value, a small dip nothing). Only
 * sessions with an own_usd row.
 * @returns {Map<string, number>} session id -> USD
 */
function ownCosts(rows, { from = -Infinity, to = Infinity } = {}) {
  const per = new Map();
  for (const r of rows ?? []) {
    if (r?.event !== 'session' || !r.session_id || num(r.own_usd) == null) continue;
    const t = Date.parse(r.usage_at ?? r.time ?? '');
    if (!Number.isFinite(t)) continue;
    if (!per.has(r.session_id)) per.set(r.session_id, []);
    per.get(r.session_id).push({ t, usd: r.own_usd });
  }
  const out = new Map();
  for (const [id, list] of per) {
    list.sort((a, b) => a.t - b.t || a.usd - b.usd);
    let hwm = 0;
    let usd = 0;
    for (const x of list) {
      const step = counterStep(hwm, x.usd);
      if (x.t >= from && x.t < to) usd += step.growth;
      hwm = step.hwm;
    }
    out.set(id, usd);
  }
  return out;
}

/**
 * The transcript reader for a host that keeps none the core can read (Codex and Antigravity today): every list is
 * empty, every lookup null, the folder ''. `none: true` lets a caller say "not measured".
 */
const NO_TRANSCRIPTS = Object.freeze({
  none: true,
  transcriptsDir: () => '',
  listTranscripts: () => [],
  listSubagents: () => [],
  readLines: () => [],
  newestTranscript: () => null,
  sessionOfTranscript: () => null,
  findAgentTranscript: () => null,
});

/**
 * The transcript reader of the running orchestrator's own sessions (form H, HN-3a: lib/hostSession.js hostPart), for
 * cli/events.mjs and the board's statistics. The default client (Claude) when no host is recorded, as before; a host
 * without transcripts gets NO_TRANSCRIPTS (never a Claude folder read for a Codex or Antigravity host). Never throws.
 * @param {{ env?: object, cursor?: object|null, folder?: string }} [opts] currentHost's options (tests)
 */
function hostTranscripts(opts) {
  const tr = require('./hostSession.js').hostPart('transcripts', opts);
  return tr && typeof tr.transcriptsDir === 'function' ? tr : NO_TRANSCRIPTS;
}

/**
 * The subagents per session from the transcript folders: Map session id -> Set of agent ids (empty when none).
 * `client` (HN-3a, form S): the row or client id the sessions belong to; its adapter's file rule lists them
 * (lib/clients/claude/transcript.js for Claude). Left out: the host's (lib/hostSession.js hostClient, HN-10; none for
 * an unknown host id). A client without
 * transcripts.listSubagents (Codex and Antigravity today) gives an empty set per session: nothing subtracted, never a
 * Claude folder read for another client.
 * @param {string} transcriptsDir
 * @param {Iterable<string>} sessionIds
 * @param {{ client?: unknown, sourceOf?: (rowOrId: unknown) => object|null }} [o] sourceOf: the adapter lookup (tests)
 */
function readAgentsBySession(transcriptsDir, sessionIds, { client, sourceOf = null } = {}) {
  const C = require('./clients/index.js');
  let T = null;
  try {
    T = (client === undefined && !sourceOf ? require('./hostSession.js').hostClient() : (sourceOf ?? C.source)(client ?? null))?.transcripts ?? null;
  } catch {
    T = null; // error-ignored: an adapter that cannot load lists no subagents
  }
  const list = typeof T?.listSubagents === 'function' && transcriptsDir ? (id) => T.listSubagents(transcriptsDir, id) : () => [];
  const out = new Map();
  for (const id of sessionIds ?? []) out.set(id, new Set(list(id).map((x) => x.agent)));
  return out;
}

/**
 * The orchestration overhead in [from, to) (see the header).
 * @param {{ rows: object[], events: object[], from: number, to: number, merged: number, trackUsd: number,
 *   agentsBySession?: Map<string, Set<string>> }} x  events = timeCost.usageEvents; merged and trackUsd = the
 *   headline's merged count and total (costEstimate.perMergedChange), so the figures share one window
 * @returns {{ sessions: number, gross_usd: number, subagent_usd: number, usd: number, usd_per_merged: number|null,
 *   share_pct: number|null, other: { sessions: number, gross_usd: number, subagent_usd: number, usd: number },
 *   subagents_known: boolean, own_known: boolean, own_sessions: number }}  own_known = an orchestrator session's own_usd
 *   was used; own_sessions = how many orchestrator sessions it was used for (the rest are the fallback estimate)
 */
function orchestrationOverhead({ rows, events = [], from, to, merged = 0, trackUsd = 0, agentsBySession = new Map() }) {
  const inWindow = (t) => Number.isFinite(t) && t >= from && t < to;
  const costs = sessionCosts(rows, { from, to });
  const owned = ownCosts(rows, { from, to });
  const part = (list) => {
    let gross = 0;
    let sub = 0;
    let net = 0;
    let ownSessions = 0;
    for (const s of list) {
      // The session's own transcript cost when its rows carry it: the status line total less that is the subagents.
      if (owned.has(s.session_id)) {
        const own = owned.get(s.session_id);
        gross += s.usd;
        sub += Math.max(0, s.usd - own);
        net += own;
        ownSessions += 1;
        continue;
      }
      // cicd-RV54 (COST-METRICS-FIX-1 L2): a session with no own_usd row (rows written before the column existed, or a
      // status line that cannot read the transcript) has no own figure to use, so it keeps the estimate: the status line
      // total less the subagent events. Dropping it would hide that session's overhead; the line names how many.
      const agents = agentsBySession.get(s.session_id) ?? new Set();
      const own = (events ?? [])
        .filter((h) => agents.has(h.agent) && inWindow(Date.parse(h.time ?? '')))
        .reduce((x, h) => x + (Number(h.usd) || 0), 0);
      gross += s.usd;
      sub += Math.min(own, s.usd);
      net += Math.max(0, s.usd - own);
    }
    return { sessions: list.length, own_sessions: ownSessions, gross_usd: round2(gross), subagent_usd: round2(sub), usd: round2(net) };
  };
  const orch = part(costs.filter((s) => s.orchestrator));
  const other = part(costs.filter((s) => !s.orchestrator));
  const both = orch.usd + (Number(trackUsd) || 0);
  return {
    ...orch,
    usd_per_merged: merged > 0 ? round2(orch.usd / merged) : null,
    share_pct: orch.sessions && both > 0 ? round1((orch.usd / both) * 100) : null,
    other,
    subagents_known: costs.some((s) => (agentsBySession.get(s.session_id)?.size ?? 0) > 0),
    own_known: costs.some((s) => s.orchestrator && owned.has(s.session_id)),
  };
}

/** The overhead as text lines for `ravenseat cost` (after the headline). */
function overheadLines(o, label) {
  const $ = (x) => `$${Number(x).toFixed(2)}`;
  if (!o.sessions && !o.other.sessions)
    return [
      `Orchestration overhead (${label}): no session cost recorded (the status line saves it; ravenseat setup --settings sets it up).`,
    ];
  const out = [];
  if (o.sessions)
    out.push(
      `Orchestration overhead (${label}): ${$(o.usd)} in ${o.sessions} orchestrator session(s)` +
        (o.usd_per_merged != null ? ` = ${$(o.usd_per_merged)} per merged change` : '') +
        (o.share_pct != null ? `, ${o.share_pct} % of track cost + overhead` : '') +
        ' (not in the figure above)',
      o.own_known
        ? `  own transcript cost ${$(o.usd)} (own_usd); session total ${$(o.gross_usd)} from the status line, of which ${$(o.subagent_usd)} is subagents and not counted here` +
            (o.own_sessions != null && o.own_sessions < o.sessions
              ? `; ${o.sessions - o.own_sessions} session(s) without own_usd rows estimated as the status line minus their subagent events`
              : '')
        : `  session total ${$(o.gross_usd)} from the status line, minus ${$(o.subagent_usd)} for the subagents the session started` +
            (o.subagents_known ? '' : ' (no subagent transcripts found for the session: nothing subtracted)'),
    );
  else out.push(`Orchestration overhead (${label}): no orchestrator session cost recorded in the window.`);
  if (o.other.sessions)
    out.push(`  other main sessions (not bound as the orchestrator): ${$(o.other.usd)} in ${o.other.sessions} session(s)`);
  return out;
}

// ---- Flow figures ------------------------------------------------------------------------------------------------

/**
 * Did this `resumed` entry's round really run? `ravenseat resume` only prepares a round, so its attempt (same round number)
 * must have started or delivered. Tasks from before attempts existed have none: their rounds count.
 */
function roundRan(o, r) {
  const attempts = (Array.isArray(o?.attempts) ? o.attempts : []).filter((x) => x?.round === r?.round);
  return !attempts.length || attempts.some((x) => x.started || x.delivered_sha || x.state === 'running');
}
/** The fix rounds that ran. The cap in lib/doneCheck.js counts every one issued, on purpose: it stops a loop. */
const fixList = (o) => (Array.isArray(o?.resumed) ? o.resumed : []).filter((r) => r?.reason === 'fix' && roundRan(o, r));
const fixRounds = (o) => fixList(o).length;

/** The commits a `git log --format=%B` text says were reverted ("This reverts commit <sha>"). */
function revertedCommitsIn(text) {
  return new Set([...String(text ?? '').matchAll(/This reverts commit ([0-9a-f]{7,40})/g)].map((m) => m[1]));
}

/** The task's `fixes` as a list (a string or a list; lib/fixLinks.js). */
const fixesOf = (o) => (Array.isArray(o?.fixes) ? o.fixes : typeof o?.fixes === 'string' && o.fixes ? [o.fixes] : []);
/** Is the task a fix task of another task (`fixes`, or a QA fix with `qa_original`)? Fix tasks are not merged changes. */
const isFixTask = (o) => (typeof o?.qa_original === 'string' && o.qa_original !== o.id) || fixesOf(o).length > 0;
const per10 = (n, of) => (of > 0 ? round1((n / of) * 10) : null);

/**
 * The right-first-time figures for the merged tasks (see the header).
 * @param {object[]} merged the tasks done in the window that are not fix tasks
 * @param {object} queue  for the other tasks (fix tasks) and the changelog
 * @param {object|null} plans the plan register (findings with `finding.causes`); null = no findings known
 * @param {(o: object) => boolean} wasReverted the merge was undone afterwards: one defect
 */
function rightFirstTime(merged, queue, plans, wasReverted = () => false) {
  const tasks = (queue?.tasks ?? []).filter(Boolean);
  const log = (Array.isArray(queue?.changelog) ? queue.changelog : []).filter((e) => e && Array.isArray(e.changes));
  // The changelog keeps its last entries only: when entry 1 is gone, what happened before the oldest kept one is unknown.
  const oldestNr = log.reduce((m, e) => Math.min(m, Number(e.nr) || Infinity), Infinity);
  const oldestAt = log.reduce((m, e) => Math.min(m, Date.parse(e.at ?? '') || Infinity), Infinity);
  const complete = !log.length || oldestNr <= 1;
  // ST-DATA-1: a queue joined with the archived changelog (lib/changelogArchive.js statisticsQueue) is complete from
  // `changelog_from` on, though its oldest kept entry is later (only the owner's and the status rows are read back).
  const completeFrom = Date.parse(queue?.changelog_from ?? '');
  const findings = (plans?.entries ?? []).filter((p) => p?.finding && Array.isArray(p.finding.causes));
  // STATS-28D-SPEED-1: each list indexed once by the task id it names (it was searched again for every merged task,
  // seconds for a 28-day window on a long queue). The same matches in the same order as the filters it replaces.
  const push = (m, k, v) => (m.has(k) ? m.get(k).push(v) : m.set(k, [v]));
  const fixBy = new Map();
  for (const t of tasks) {
    const ids = new Set(fixesOf(t));
    ids.add(t.qa_original);
    for (const id of ids) push(fixBy, id, t);
  }
  const causedBy = new Map();
  for (const p of findings) for (const id of new Set(p.finding.causes)) push(causedBy, id, p);
  const reopenedIds = new Set();
  const ownerAt = new Map();
  for (const e of log) {
    for (const c of e.changes) if (c?.field === 'status' && c.before === 'done' && c.after !== 'done') reopenedIds.add(c.id);
    if (!OWNER_BY.has(String(e.by ?? '').trim())) continue;
    const t = Date.parse(e.at ?? ''); // node-safety-ok: NaN fails both bounds below, as in the filter it replaces
    for (const id of new Set(e.changes.map((c) => c?.id))) push(ownerAt, id, t);
  }
  let right = 0;
  let defects = 0;
  let interventions = 0;
  let known = 0;
  const misses = [];
  const byClass = new Map();
  const reasons = { fix_round: 0, qa_deviation: 0, reopened: 0, reverted: 0, defect: 0 };
  for (const o of merged) {
    const fixTasks = (fixBy.get(o.id) ?? []).filter((t) => t.id !== o.id);
    const caused = causedBy.get(o.id) ?? [];
    const qa = o.qa_status === 'deviation' || (typeof o.qa_note === 'string' && !!o.qa_note);
    const reopened = reopenedIds.has(o.id);
    const rounds = fixRounds(o);
    const reverted = wasReverted(o);
    const d = fixTasks.length + caused.length + (reverted ? 1 : 0);
    defects += d;
    const ok = !rounds && !qa && !reopened && !d;
    const cls = CLASSES.has(o.class) ? o.class : NO_CLASS;
    const row = byClass.get(cls) ?? { class: cls, merged: 0, right: 0, fix_rounds: 0 };
    row.merged += 1;
    row.fix_rounds += rounds;
    if (ok) row.right += 1;
    byClass.set(cls, row);
    if (rounds) reasons.fix_round += 1;
    if (qa) reasons.qa_deviation += 1;
    if (reopened) reasons.reopened += 1;
    if (reverted) reasons.reverted += 1;
    if (fixTasks.length + caused.length) reasons.defect += 1;
    if (ok) right += 1;
    else
      misses.push({
        id: o.id,
        fix_rounds: rounds,
        qa_deviation: qa,
        reopened,
        reverted,
        defects: [...fixTasks.map((t) => t.id), ...caused.map((p) => p.id), ...(reverted ? [`${o.id} reverted`] : [])],
      });
    // Owner interventions: the owner's logged edits of the task while it ran (start to done).
    const start = Date.parse(o.started ?? o.picked_at ?? '');
    const end = Date.parse(o.done ?? '');
    if (!Number.isFinite(start) || !Number.isFinite(end) || (!complete && !(oldestAt <= start) && !(completeFrom <= start))) continue;
    known += 1;
    for (const t of ownerAt.get(o.id) ?? []) if (t >= start && t <= end) interventions += 1;
  }
  return {
    merged: merged.length,
    right,
    rate_pct: merged.length ? round1((right / merged.length) * 100) : null,
    defects,
    defects_per_10: per10(defects, merged.length),
    findings_linked: findings.length > 0,
    interventions,
    interventions_known: known,
    interventions_per_10: per10(interventions, known),
    misses,
    byClass: [...CLASSES, NO_CLASS].filter((c) => byClass.has(c)).map((c) => byClass.get(c)),
    reasons,
  };
}

/** The item dispositions that say a fix round worked on the item (open at the round, or fixed). */
const FIX_KINDS = new Set([null, undefined, 'fixed']);

/**
 * The reviewer types that caused one fix round (STATS-MEASURE-1, B3). `--from <reviewer>` names them when given (a red
 * done command, done_when, is no reviewer's). Since RES-CAUSE-1 (11.12) the orchestrator passes `--cause review-H|M`
 * instead, so for such a round without `from` the reviewers are read from the task's review items: each H or M item
 * that was there at the round's time (added before it, not closed before it), not deferred and not closed as
 * rejected or placed in a task, gives its reviewer and the reviewers of the keys joined to it (`<type>#<round>:<code>`).
 * Any other round names no reviewer. Pure.
 * @returns {string[]}
 */
function reviewersOfRound(o, r) {
  const given = (Array.isArray(r?.from) ? r.from : []).filter((x) => x && x !== DONE_WHEN);
  if (given.length) return [...new Set(given)];
  if (!/^review-[HM]$/.test(String(r?.cause ?? ''))) return [];
  const t = Date.parse(r?.time ?? ''); // node-safety-ok: NaN is checked with Number.isFinite in the loop
  const out = new Set();
  for (const x of Array.isArray(o?.review_items) ? o.review_items : []) {
    if (!x || (x.severity !== 'H' && x.severity !== 'M') || x.mark === 'defer' || !FIX_KINDS.has(x.disposition?.kind)) continue;
    const added = Date.parse(x.added ?? ''); // node-safety-ok: checked with Number.isFinite below
    const closed = Date.parse(x.closed ?? ''); // node-safety-ok: checked with Number.isFinite below
    if (Number.isFinite(t) && ((Number.isFinite(added) && added > t) || (Number.isFinite(closed) && closed < t))) continue;
    if (typeof x.reviewer === 'string' && x.reviewer) out.add(x.reviewer);
    for (const k of [x.key, ...(Array.isArray(x.also) ? x.also : [])]) {
      const m = /^([^#\s]+)#/.exec(String(k ?? ''));
      if (m) out.add(m[1]);
    }
  }
  return [...out];
}

/** The reviewer types to show: the given ones plus every `reviewer...` type in the measurements. */
function reviewerTypeList(done, types) {
  const out = [...(types ?? [])];
  for (const o of done)
    for (const a of o.cost.agents) if (/^reviewer(-|$)/.test(a?.type ?? '') && !out.includes(a.type)) out.push(a.type);
  return out;
}

/**
 * The reviewer hit rate over the tasks done in [from, to) with a cost measurement (see the header).
 * @param {string[]|null} types the reviewer types (queueLogic.REVIEWER_TYPES: the fixed ones and the helpers)
 */
function reviewerStatistics(queue, { from, to, types = null }) {
  const inWindow = (t) => Number.isFinite(t) && t >= from && t < to;
  const done = (queue?.tasks ?? []).filter(
    (o) => o && o.external !== true && o.status === 'done' && inWindow(Date.parse(o.done ?? '')) && Array.isArray(o.cost?.agents),
  );
  const pairs = done.flatMap((o) => fixList(o).map((r) => ({ r, by: reviewersOfRound(o, r) })));
  const rounds = pairs.map((p) => p.r);
  const attributed = pairs.filter((p) => p.by.length).length;
  // The rounds a reviewer may have caused: a named reviewer, a review cause, or no cause recorded (older rounds).
  const reviewRounds = pairs.filter((p) => p.by.length || p.r.cause == null || /^review-/.test(String(p.r.cause))).length;
  const measured = reviewRounds > 0 && attributed / reviewRounds >= ATTRIBUTED_SHARE;
  const rows = [];
  for (const type of reviewerTypeList(done, types)) {
    const row = { type, runs: 0, tasks: 0, with_findings: 0, no_line: 0, fixes: 0, dismissed: 0 };
    for (const o of done) {
      const mine = o.cost.agents.filter((a) => a?.type === type);
      if (!mine.length) continue;
      row.tasks += 1;
      row.runs += mine.length;
      const hit = mine.filter((a) => a.findings && (Number(a.findings.H) || 0) + (Number(a.findings.M) || 0) + (Number(a.findings.L) || 0) > 0).length;
      row.no_line += mine.filter((a) => !a.findings).length;
      const fixes = fixList(o).filter((r) => reviewersOfRound(o, r).includes(type)).length;
      row.with_findings += hit;
      row.fixes += fixes;
      row.dismissed += Math.max(0, hit - fixes);
    }
    if (row.runs) rows.push(row);
  }
  // B3: the "0 fixes" hint only when most review rounds name their reviewer; else one "not measured" line in its place
  // (2 stray --from rows on 18.12 used to switch the hint on for every type).
  const idle = rows.filter((r) => r.runs >= REVIEWER_HINT_RUNS && r.fixes === 0);
  const hints = measured
    ? idle.map((r) => `${r.type}: 0 fixes in ${r.runs} runs`)
    : idle.length && reviewRounds
      ? [`reviewer fixes not measured: ${attributed} of ${reviewRounds} review fix round(s) name a reviewer`]
      : [];
  return { tasks: done.length, rows, fix_rounds: rounds.length, attributed, review_rounds: reviewRounds, measured, hints };
}

/** The owner action times in the queue (see the header, autonomy), as ms, sorted. */
function ownerActionTimes(queue) {
  const isOwner = (by) => OWNER_BY.has(String(by ?? '').trim());
  const out = [];
  const push = (t) => {
    const ms = Date.parse(t ?? '');
    if (Number.isFinite(ms)) out.push(ms);
  };
  for (const e of Array.isArray(queue?.changelog) ? queue.changelog : []) {
    if (isOwner(e?.by)) push(e.at);
    if (e?.undone && isOwner(e.undone.by)) push(e.undone.at);
  }
  for (const r of Object.values(queue?.resolutions ?? {})) if (isOwner(r?.by)) push(r.time);
  // The auto-accept approves through the same path; its log (auto_accepted) tells those apart (as lib/ownerWait.js).
  const auto = new Set((Array.isArray(queue?.auto_accepted) ? queue.auto_accepted : []).map((x) => `${x?.id} ${x?.at}`));
  for (const o of (queue?.tasks ?? []).filter(Boolean)) {
    if (o.approved && !auto.has(`${o.id} ${o.approved}`)) push(o.approved);
    if (o.qa_ok && o.qa_ok_by !== 'auto') push(o.qa_ok);
    if (isOwner(o.added_by)) push(o.added_at); // also the QA fix task: the time of the deviation
  }
  return out.sort((a, b) => a - b);
}

/** The longest stretch in [from, to) with work running and no owner action, in ms (see the header). */
function longestStretch(queue, { from, to }) {
  const spans = [];
  for (const o of (queue?.tasks ?? []).filter((x) => x && x.external !== true)) {
    const a = Date.parse(o.started ?? o.picked_at ?? '');
    if (!Number.isFinite(a)) continue;
    const end = Date.parse(o.done ?? o.delivered ?? '');
    const b = Number.isFinite(end) ? end : ['picked', 'running', 'review'].includes(o.status) ? to : NaN;
    const x = Math.max(a, from);
    const y = Math.min(b, to);
    if (Number.isFinite(y) && y > x) spans.push([x, y]);
  }
  spans.sort((p, q) => p[0] - q[0]);
  // The union of the work spans: the times when something ran.
  const union = [];
  for (const [a, b] of spans) {
    const last = union[union.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else union.push([a, b]);
  }
  const cuts = ownerActionTimes(queue);
  let best = 0;
  for (const [a, b] of union) {
    let s = a;
    for (const c of cuts.filter((t) => t > a && t < b)) {
      best = Math.max(best, c - s);
      s = c;
    }
    best = Math.max(best, b - s);
  }
  return best;
}

/** Did the owner act on the task while it ran (a changelog entry, a QA deviation, an answer to its fix-round cap)? */
function ownerTouched(o, queue) {
  const start = Date.parse(o.started ?? o.picked_at ?? o.added_at ?? '');
  const end = Date.parse(o.done ?? '');
  const inSpan = (t) => Number.isFinite(t) && (!Number.isFinite(start) || t >= start) && (!Number.isFinite(end) || t <= end);
  const logged = (Array.isArray(queue?.changelog) ? queue.changelog : []).some(
    (e) =>
      OWNER_BY.has(String(e?.by ?? '').trim()) &&
      inSpan(Date.parse(e.at ?? '')) &&
      (Array.isArray(e.changes) ? e.changes : []).some((c) => c?.id === o.id),
  );
  const qa = o.qa_status === 'deviation' || (typeof o.qa_note === 'string' && !!o.qa_note);
  // The fix-round cap question <id>.fixcap<N> (lib/doneCheck.js capQuestionId): the whole id, cut only when the question
  // id would pass 40 characters. So T-1.fixcap3 is never about T-10.
  const isCap = (q) => {
    const m = /^(.+)(\.fixcap\d+(?:\.\d+)?)$/.exec(String(q));
    return !!m && String(o.id).slice(0, 40 - m[2].length) === m[1];
  };
  const cap =
    (Array.isArray(queue?.resolved) ? queue.resolved : []).some(isCap) || Object.keys(queue?.resolutions ?? {}).some(isCap);
  return logged || qa || cap;
}

/**
 * The autonomy figures (see the header).
 * @param {object[]} merged the merged tasks (as for rightFirstTime)
 * @param {object} rft the rightFirstTime result (its interventions and misses)
 */
function autonomyStatistics(queue, merged, rft, { from, to }) {
  const tasks = (queue?.tasks ?? []).filter(Boolean);
  const byId = new Map(tasks.map((o) => [o.id, o]));
  const missed = new Map(rft.misses.map((m) => [m.id, m]));
  // A defect is fixed when its fix task is done; a finding when a task made from it (plan = its id) is done.
  const fixedDefect = (d) => (byId.has(d) ? byId.get(d).status === 'done' : tasks.some((o) => o.plan === d && o.status === 'done'));
  const verified = merged.filter((o) => {
    const m = missed.get(o.id);
    return !m || (o.qa_status !== 'deviation' && !m.reopened && m.defects.every(fixedDefect));
  }).length;
  const inWindow = (t) => Number.isFinite(t) && t >= from && t < to;
  const done = tasks.filter((o) => o.external !== true && o.status === 'done' && inWindow(Date.parse(o.done ?? '')));
  const corrected = {
    fix_rounds: { total: 0, without_owner: 0 },
    done_when: { total: 0, without_owner: 0 },
    base_fix: { total: 0, without_owner: 0 },
  };
  for (const o of done) {
    const alone = !ownerTouched(o, queue);
    for (const r of fixList(o)) {
      const k = (Array.isArray(r.from) ? r.from : []).includes(DONE_WHEN) ? 'done_when' : 'fix_rounds';
      corrected[k].total += 1;
      if (alone) corrected[k].without_owner += 1;
    }
    if (o.added_by === 'base gate') {
      corrected.base_fix.total += 1;
      if (alone) corrected.base_fix.without_owner += 1;
    }
  }
  const parts = Object.values(corrected);
  return {
    verified,
    verified_per_intervention: rft.interventions > 0 ? round1(verified / rft.interventions) : null,
    longest_stretch_h: round1(longestStretch(queue, { from, to }) / 3_600_000),
    corrected: {
      ...corrected,
      total: parts.reduce((s, x) => s + x.total, 0),
      without_owner: parts.reduce((s, x) => s + x.without_owner, 0),
    },
  };
}

/** Where a task came from (see the header): fix, triage, agent, owner or other. */
function inflowSource(o, tasks) {
  if (isFixTask(o) || o.added_by === 'base gate') return 'fix';
  if (typeof o.plan === 'string' && o.plan.startsWith(FINDING_PREFIX)) return 'triage';
  if (o.approved || o.status === 'proposed' || isAgentSource(o.added_by, tasks)) return 'agent';
  if (OWNER_BY.has(String(o.added_by ?? '').trim())) return 'owner';
  return 'other';
}

/** The inflow in [from, to) by source, and added versus done for the INFLOW_WEEKS whole weeks before `to`. */
function inflowStatistics(queue, { from, to }) {
  const tasks = (queue?.tasks ?? []).filter((o) => o && o.external !== true);
  const between = (t, a, b) => Number.isFinite(t) && t >= a && t < b;
  const by = Object.fromEntries(INFLOW_SOURCES.map((k) => [k, 0]));
  let added = 0;
  for (const o of tasks) {
    if (!between(Date.parse(o.added_at ?? ''), from, to)) continue;
    added += 1;
    by[inflowSource(o, tasks)] += 1;
  }
  const weeks = [];
  for (let i = INFLOW_WEEKS; i >= 1; i--) {
    const a = to - i * 7 * DAY_MS;
    const b = a + 7 * DAY_MS;
    weeks.push({
      from: new Date(a).toISOString(),
      in: tasks.filter((o) => between(Date.parse(o.added_at ?? ''), a, b)).length,
      out: tasks.filter((o) => o.status === 'done' && between(Date.parse(o.done ?? ''), a, b)).length,
    });
  }
  const growing = weeks.every((w) => w.in > w.out);
  return {
    added,
    by,
    weeks,
    hint: growing
      ? `inflow exceeded outflow ${INFLOW_WEEKS} weeks in a row (added ${weeks.map((w) => w.in).join(', ')}; ` +
        `done ${weeks.map((w) => w.out).join(', ')})`
      : null,
  };
}

// ---- Gates run twice (CI-1, roadmap 6h: measure before building anything) ---------------------------------------
//
// After `ravenseat merge` the base gate checks the merge commit. When that commit has exactly the track tip's tree and
// ravenseat's own gate run was green on it, the skip rule (lib/baseHealth.js skipEvidence) records green without running;
// otherwise the same kind of gates run again on the base. Read only, from rows that already exist:
//   - the baseGate rows (cli/baseHealth.mjs logBaseGate, one per recorded verdict). After a merge = no note, or the flaky
//     check's note; the check before a merge ("checked before merging"), the CI watch ("ci watch:") and an undo's check
//     ("after ... undo") are not merges. skipped = the skip rule hit. The run time: duration_s, or, when the base gate
//     IS the quick gates (the row has no time), the gate rows on that sha (the merge step's quick gates).
//   - the gate rows' wait_sec (lib/gateQueue.js: seconds waiting for a gate slot; only a run that needed one has it).
//     A wait under a second is a free slot, not a wait. The merge lock never waits (a second merge is refused at once),
//     so there is no merge queue wait to count.
// No new storage: a decision about CI-3 / CI-4 reads these numbers first.

/** A baseGate row's note that marks a verdict that was not the check after a merge. */
const NOT_AFTER_MERGE = /^(checked before merging|ci watch:|after .*undo)/;
/** A gate queue wait of at least this many seconds counts as a wait. */
const WAIT_MIN_S = 1;
/** Seconds in words: "65 s" under 100 s, then minutes, then hours with one decimal. */
const secondsText = (s) => (s < 100 ? `${Math.round(s)} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${round1(s / 3600)} h`);

/**
 * The "Gates run twice" figures in [from, to) (see above). `merges` counts the merges the base gate checked; `baseGateOn`
 * is the setting now (baseHealth.baseGateSetup().enabled; null = not known). `base_gate_off`: it is off and checked none.
 * @returns {{ merges: number, skipped: number, ran_again: number, extra_s: number, skip_pct: number|null,
 *   before_merge: number, base_gate_off: boolean,
 *   wait: { runs: number, waited: number, total_s: number, max_s: number|null }, text: string, meaning: string }}
 */
function gatesTwice(rows, { from, to, baseGateOn = null }) {
  const verdicts = rowsOf(rows, 'baseGate', from, to);
  const gateRuns = rowsOf(rows, 'gate', from, to);
  const merges = verdicts.filter((r) => !NOT_AFTER_MERGE.test(String(r.note ?? '')));
  const before = verdicts.filter((r) => /^checked before merging/.test(String(r.note ?? ''))).length;
  const skipped = merges.filter((r) => r.skipped).length;
  const again = merges.filter((r) => !r.skipped);
  // The merge step's quick gates on a sha, for a verdict row without its own run time.
  const onSha = (sha) => gateRuns.filter((g) => sha && g.sha === sha).reduce((s, g) => s + (num(g.duration_s) ?? 0), 0);
  const extra = round1(again.reduce((s, r) => s + (num(r.duration_s) ?? onSha(r.tip)), 0));
  const waits = gateRuns.map((g) => num(g.wait_sec)).filter((w) => w != null && w >= WAIT_MIN_S);
  const wait = {
    runs: gateRuns.length,
    waited: waits.length,
    total_s: round1(waits.reduce((a, b) => a + b, 0)),
    max_s: waits.length ? Math.max(...waits) : null,
  };
  const off = !merges.length && baseGateOn === false;
  const head = merges.length
    ? `${again.length} of ${merges.length} merge${merges.length === 1 ? '' : 's'} ran the gates again on the merge commit` +
      `${again.length && extra ? ` (${secondsText(extra)} in all)` : ''}; the skip rule reused the track's green run for ${skipped}.`
    : off
      ? 'The base gate is off, so no merge is checked again.'
      : 'No merges checked yet in the window.';
  const queue = wait.runs
    ? `Gate queue: ${wait.waited} of ${wait.runs} run${wait.runs === 1 ? '' : 's'} waited for a slot` +
      (wait.waited ? `, ${secondsText(wait.total_s)} in all, longest ${secondsText(wait.max_s)}.` : '.')
    : 'Gate queue: no gate run in the window.';
  return {
    merges: merges.length,
    skipped,
    ran_again: again.length,
    extra_s: extra,
    skip_pct: merges.length ? round1((skipped / merges.length) * 100) : null,
    before_merge: before,
    base_gate_off: off,
    wait,
    text: `${head} ${queue}`,
    meaning:
      'A merge whose commit has the same tree as the track, with a green run of ravenseat\'s own on it, reuses that run; ' +
      'every other merge runs the gates a second time on the base.',
  };
}

/**
 * The flow figures in [from, to).
 *   firstPass: the tasks that reached done in the window (not fix tasks of another task: `fixes` or `qa_original`),
 *     and how many of them had 0 fix rounds (queue.json `resumed`, so it also covers the time before the rows existed),
 *   fixRounds: per merged task (the same tasks), and the fixRound rows started in the window,
 *   mergeConflicts: the mergeConflict rows (not the merge guard's stops, counted apart), per week,
 *   baseGate: recorded verdicts, how many were skipped by the skip rule, red verdicts and red tips, the median run time,
 *   pushes: the push rows (deduplicated on tip + time), the merged tasks and commits per push,
 *   triage: the verdicts by word,
 *   rightFirstTime, autonomy, reviewers, inflow: the quality figures (see the header).
 * @param {{ from: number, to: number, plans?: object|null, reviewerTypes?: string[]|null, baseGateOn?: boolean|null }} window  plans = the plan
 *   register (for the findings' causes), reviewerTypes = queueLogic.REVIEWER_TYPES, baseGateOn = is the base gate on now
 *   (null = not known; gatesTwice)
 */
function flowStatistics(queue, rows, { from, to, plans = null, reviewerTypes = null, revertedCommits = new Set(), baseGateOn = null }) {
  const weeks = Math.max(1 / 7, (to - from) / (7 * DAY_MS));
  const inWindow = (t) => Number.isFinite(t) && t >= from && t < to;
  const tasks = (queue?.tasks ?? []).filter((o) => o && o.external !== true);
  const merged = tasks.filter((o) => o.status === 'done' && inWindow(Date.parse(o.done ?? '')) && !isFixTask(o));
  const rounds = merged.map(fixRounds);
  const first = rounds.filter((n) => n === 0).length;

  // A merge that was undone: the commit was reverted on the base, or the task was cancelled after it merged. A cancelled
  // one is no longer "done", but it did merge, so right first time must still see it.
  const cancelledMerges = tasks.filter(
    (o) => o.status === 'cancelled' && o.merge_commit && inWindow(Date.parse(o.t_merge ?? o.done ?? '')) && !isFixTask(o),
  );
  const wasReverted = (o) => !!o.merge_commit && (o.status === 'cancelled' || revertedCommits.has(o.merge_commit));
  const rft = rightFirstTime([...merged, ...cancelledMerges], queue, plans, wasReverted);
  const fixRows = rowsOf(rows, 'fixRound', from, to);
  const byId = new Map(tasks.map((o) => [o.id, o]));
  // The row is written when the round is prepared; a round that never ran is not one (a row without its task counts).
  const ranRow = (r) => !byId.has(r.task) || roundRan(byId.get(r.task), r);
  const conflicts = rowsOf(rows, 'mergeConflict', from, to);
  const real = conflicts.filter((r) => !r.guard);
  const gates = rowsOf(rows, 'baseGate', from, to);
  const red = gates.filter((r) => r.ok === false);
  const flakyCommands = {};
  for (const r of rowsOf(rows, 'flakyGate', from, to))
    for (const c of r.commands ?? []) flakyCommands[c] = (flakyCommands[c] ?? 0) + 1;
  const durations = gates.map((r) => num(r.duration_s)).filter((x) => x != null);
  const seen = new Set();
  const pushes = rowsOf(rows, 'push', from, to).filter((r) => {
    const k = `${r.tip}|${r.time}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const sizes = pushes.map((r) => Number(r.task_count) || 0);
  const commits = pushes.map((r) => num(r.commits)).filter((x) => x != null);
  const triage = {};
  for (const r of rowsOf(rows, 'triage', from, to)) triage[r.verdict] = (triage[r.verdict] ?? 0) + 1;

  return {
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    firstPass: {
      merged: merged.length,
      first_pass: first,
      rate_pct: merged.length ? round1((first / merged.length) * 100) : null,
    },
    fixRounds: {
      per_task: merged.length ? round2(rounds.reduce((a, b) => a + b, 0) / merged.length) : null,
      started: fixRows.filter((r) => r.reason === 'fix' && ranRow(r)).length,
      continuations: fixRows.filter((r) => r.reason !== 'fix').length,
    },
    mergeConflicts: {
      count: real.length,
      per_week: round1(real.length / weeks),
      files: real.reduce((s, r) => s + (Number(r.files) || 0), 0),
      guard_stops: conflicts.length - real.length,
    },
    baseGate: {
      verdicts: gates.length,
      skipped: gates.filter((r) => r.skipped).length,
      red: red.length,
      red_tips: new Set(red.map((r) => r.tip)).size,
      median_s: durations.length ? round1(median(durations)) : null,
    },
    pushes: {
      count: pushes.length,
      per_week: round1(pushes.length / weeks),
      tasks_per_push: pushes.length ? round1(sizes.reduce((a, b) => a + b, 0) / pushes.length) : null,
      max_tasks: sizes.length ? Math.max(...sizes) : null,
      commits_per_push: commits.length ? round1(commits.reduce((a, b) => a + b, 0) / commits.length) : null,
      red_tip: pushes.filter((r) => r.base_health === 'red').length,
    },
    // The flaky check (cli/baseHealth.mjs): base gate commands that were red, then green on a rerun on the same sha.
    flakyGates: { count: Object.values(flakyCommands).reduce((x, y) => x + y, 0), commands: flakyCommands },
    // CI-1: the skip rule's hits against the gates that ran again after a merge, and the gate queue wait.
    gatesTwice: gatesTwice(rows, { from, to, baseGateOn }),
    triage,
    // The quality figures (see the header).
    rightFirstTime: rft,
    autonomy: autonomyStatistics(queue, merged, rft, { from, to }),
    reviewers: reviewerStatistics(queue, { from, to, types: reviewerTypes }),
    inflow: inflowStatistics(queue, { from, to }),
  };
}

/** The flow figures as text lines for `ravenseat cost`. */
function flowLines(f, label) {
  const pct = (x) => (x == null ? '-' : `${x} %`);
  const v = (x) => (x == null ? '-' : String(x));
  const triage = Object.entries(f.triage)
    .map(([k, n]) => `${k} ${n}`)
    .join(', ');
  return [
    `Flow (${label}):`,
    `  first pass: ${f.firstPass.first_pass} of ${f.firstPass.merged} merged with 0 fix rounds (${pct(f.firstPass.rate_pct)}); ` +
      `fix rounds per merged task ${v(f.fixRounds.per_task)}; fix rounds started ${f.fixRounds.started}, continuations ${f.fixRounds.continuations}`,
    `  merge conflicts: ${f.mergeConflicts.count} (${f.mergeConflicts.per_week} per week, ${f.mergeConflicts.files} file(s))` +
      (f.mergeConflicts.guard_stops ? `; merge guard stops ${f.mergeConflicts.guard_stops}` : ''),
    `  base gate: ${f.baseGate.verdicts} verdict(s), ${f.baseGate.skipped} by the skip rule, red ${f.baseGate.red} ` +
      `(${f.baseGate.red_tips} tip(s))` + (f.baseGate.median_s != null ? `, median run ${f.baseGate.median_s} s` : ''),
    ...(f.gatesTwice ? [`  gates run twice: ${f.gatesTwice.text}`, `    (${f.gatesTwice.meaning})`] : []),
    `  pushes: ${f.pushes.count} (${f.pushes.per_week} per week)` +
      (f.pushes.count
        ? `, ${v(f.pushes.tasks_per_push)} merged task(s) per push (max ${v(f.pushes.max_tasks)}), ` +
          `${v(f.pushes.commits_per_push)} commit(s) per push` +
          (f.pushes.red_tip ? `, ${f.pushes.red_tip} with a red base tip` : '')
        : ''),
    ...(f.flakyGates?.count
      ? [
          `  flaky gate command(s): ${f.flakyGates.count} green on a rerun (` +
            `${Object.entries(f.flakyGates.commands).map(([c, n]) => `${c} x${n}`).join(', ')})`,
        ]
      : []),
    `  triage verdicts: ${triage || 'none'}`,
    ...qualityLines(f),
  ];
}

/** The quality figures as text lines (part of flowLines). Older results without them give no lines. */
function qualityLines(f) {
  const out = [];
  const v = (x) => (x == null ? '-' : String(x));
  const r = f.rightFirstTime;
  if (r)
    out.push(
      `  right first time: ${r.right} of ${r.merged} merged (${r.rate_pct == null ? '-' : `${r.rate_pct} %`}); ` +
        `post-merge defects ${r.defects} (${v(r.defects_per_10)} per 10 merged)` +
        `; owner interventions ${r.interventions} (${v(r.interventions_per_10)} per 10 merged` +
        (r.interventions_known < r.merged ? `, ${r.merged - r.interventions_known} task(s) unknown` : '') +
        ')',
    );
  const au = f.autonomy;
  if (au) {
    const c = au.corrected;
    const per =
      au.verified_per_intervention == null
        ? `no interventions (${au.verified} verified)`
        : `${au.verified_per_intervention} (${au.verified} verified)`;
    out.push(
      `  autonomy: verified tasks per owner intervention ${per}; longest stretch without the owner ` +
        `${au.longest_stretch_h} h; corrected without the owner ${c.without_owner} of ${c.total} failure(s) ` +
        `(fix rounds ${c.fix_rounds.without_owner}/${c.fix_rounds.total}, red done commands ` +
        `${c.done_when.without_owner}/${c.done_when.total}, base red fix tasks ${c.base_fix.without_owner}/${c.base_fix.total})`,
    );
  }
  const rv = f.reviewers;
  if (rv) {
    if (!rv.rows.length) out.push('  reviewers: no measured reviewer runs in the window');
    else {
      out.push(
        `  reviewers (${rv.tasks} measured task(s); fix rounds attributed ${rv.attributed} of ${rv.fix_rounds}` +
          (rv.fix_rounds && !rv.attributed ? ', ravenseat resume --from or the review items record it' : '') +
          '):',
      );
      for (const x of rv.rows)
        out.push(
          `    ${x.type.padEnd(20)} ${x.runs} run(s), ${x.with_findings} with findings, ${x.fixes} led to a fix round, ` +
            `${x.dismissed} dismissed` +
            (x.no_line ? `, ${x.no_line} without a FINDINGS line` : ''),
        );
      for (const h of rv.hints) out.push(`  HINT ${h}`);
    }
  }
  const i = f.inflow;
  if (i) {
    const by = Object.entries(i.by)
      .filter(([, n]) => n)
      .map(([k, n]) => `${k} ${n}`)
      .join(', ');
    out.push(
      `  inflow: ${i.added} added${by ? ` (${by})` : ''}; last ${i.weeks.length} weeks added/done ` +
        i.weeks.map((w) => `${w.in}/${w.out}`).join(', '),
    );
    if (i.hint) out.push(`  HINT ${i.hint}`);
  }
  return out;
}

// ---- Load ------------------------------------------------------------------------------------------------------

/**
 * When parallelism was limited in [from, to), from the `load` rows (one per fill and start).
 * @returns {{ rows: number, limited: number, stopped: number, override: number, by: Record<string, number>,
 *   min_free_memory_pct: number|null, recent: object[] }}  recent = the last few limited or stopped rows, newest first
 */
function loadStatistics(rows, { from, to, recent = 5 } = {}) {
  const list = rowsOf(rows, 'load', from, to);
  const limited = list.filter((r) => r.limited_by);
  const stopped = list.filter((r) => r.stopped);
  const by = {};
  for (const r of limited) by[r.limited_by] = (by[r.limited_by] ?? 0) + 1;
  const free = list.map((r) => num(r.free_memory_pct)).filter((x) => x != null);
  return {
    rows: list.length,
    limited: limited.length,
    stopped: stopped.length,
    override: list.filter((r) => r.override).length,
    by,
    min_free_memory_pct: free.length ? Math.min(...free) : null,
    recent: list
      .filter((r) => r.limited_by || r.stopped)
      .slice(-recent)
      .reverse()
      .map((r) => ({
        time: r.time,
        command: r.command,
        slots: r.slots,
        max_slots: r.max_slots,
        running: r.running,
        reason: r.stopped ? r.stop_reason : r.reason,
        stopped: !!r.stopped,
      })),
  };
}

/** The load history as text lines for `ravenseat limit`. */
function loadLines(s, label) {
  if (!s.rows) return [`Load history (${label}): no fill or start recorded yet.`];
  const by = Object.entries(s.by)
    .map(([k, n]) => `${k} ${n}`)
    .join(', ');
  const out = [
    `Load history (${label}): ${s.rows} fill/start, slots limited ${s.limited}` + (by ? ` (${by})` : ''),
    `  stopped (machine full, exit 7) ${s.stopped}` +
      (s.override ? `, guard skipped by the owner ${s.override}` : '') +
      (s.min_free_memory_pct != null ? `; lowest free memory ${s.min_free_memory_pct} %` : ''),
  ];
  for (const r of s.recent)
    out.push(
      `  ${String(r.time).slice(0, 16).replace('T', ' ')} ${r.command.padEnd(5)} ${r.stopped ? 'STOPPED' : 'limited'}: ` +
        `${r.reason ?? '?'} (${r.running ?? '?'} running)`,
    );
  return out;
}

// ---- Main-session permission prompts (PERM-1) ---------------------------------------------------------------------

const HOUR_MS = 3_600_000;
/** How many first words the view names. */
const PROMPT_TOP = 5;

/** Counts per key, the largest first (ties by name), as [{ <key>: k, n }]. */
function countsBy(list, key) {
  const m = new Map();
  for (const r of list) {
    const k = r?.[key];
    if (typeof k !== 'string' || !k) continue;
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k, n]) => ({ [key]: k, n }));
}

/**
 * The main session's permission prompts in [from, to), from the `permission-prompt` rows of hook-approval-wait.mjs.
 * An hour of main-session work is a clock hour with a `session` cost row (written while a main session's cost grows,
 * lib/eventRows.js) or a prompt row: a simple, countable measure, never the wall time of a session left open overnight.
 * @returns {{ prompts: number, work_hours: number, per_hour: number|null, by_tool: {tool: string, n: number}[],
 *   by_first: {first: string, n: number}[], by_mode: Record<string, number> }}
 *   per_hour = null with no hour of work; by_first = the top `top` first words (a tool without a command has none)
 */
function promptStatistics(rows, { from = -Infinity, to = Infinity, top = PROMPT_TOP } = {}) {
  const prompts = rowsOf(rows, 'permission-prompt', from, to);
  const hours = new Set();
  for (const r of [...rowsOf(rows, 'session', from, to), ...prompts]) hours.add(Math.floor(Date.parse(r.time) / HOUR_MS));
  const byMode = {};
  for (const { mode, n } of countsBy(prompts, 'mode')) byMode[mode] = n;
  return {
    prompts: prompts.length,
    work_hours: hours.size,
    per_hour: hours.size ? round1(prompts.length / hours.size) : null,
    by_tool: countsBy(prompts, 'tool'),
    by_first: countsBy(prompts, 'first').slice(0, top),
    by_mode: byMode,
  };
}

/** The prompt figures as text lines for `ravenseat stats prompts`. */
function promptLines(s, label) {
  if (!s.prompts && !s.work_hours) return [`Permission prompts in the main session (${label}): no permission prompt and no main-session work recorded yet.`];
  const list = (xs, key) => xs.map((x) => `${x[key]} ${x.n}`).join(', ');
  const out = [
    `Permission prompts in the main session (${label}): ${s.prompts} in ${s.work_hours} hour(s) of main-session work` +
      (s.per_hour == null ? '' : ` = ${s.per_hour} per hour`),
  ];
  if (s.by_tool.length) out.push(`  by tool: ${list(s.by_tool, 'tool')}`);
  if (s.by_first.length) out.push(`  top first words: ${list(s.by_first, 'first')}`);
  const modes = Object.entries(s.by_mode).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (modes.length) out.push(`  by mode: ${modes.map(([k, n]) => `${k} ${n}`).join(', ')}`);
  return out;
}

module.exports = {
  OWNER_BY,
  RESET_SHARE,
  counterStep,
  reviewersOfRound,
  sessionCosts,
  ownCosts,
  readAgentsBySession,
  NO_TRANSCRIPTS,
  hostTranscripts,
  orchestrationOverhead,
  overheadLines,
  fixRounds,
  revertedCommitsIn,
  REVIEWER_HINT_RUNS,
  INFLOW_WEEKS,
  INFLOW_SOURCES,
  rightFirstTime,
  ownerActionTimes,
  longestStretch,
  ownerTouched,
  autonomyStatistics,
  reviewerStatistics,
  inflowSource,
  inflowStatistics,
  flowStatistics,
  flowLines,
  qualityLines,
  loadStatistics,
  loadLines,
  PROMPT_TOP,
  promptStatistics,
  promptLines,
};
