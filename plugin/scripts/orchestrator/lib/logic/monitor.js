// =============================================================
// logic/monitor.js: the views over running work: info, active tracks, tracks without an agent, silent tracks and blocker reasons.
//
// infoField, infoValueText and infoView (`info`), activeLines, startedWithoutAgent and withoutAgentLines, silentTracks
// and silentLines, the blocker reasons (openBlock, closeBlock, blockerSummary, blockerLines), and nextMigrGuard.
//
// Part of the queueLogic.js split: lib/queueLogic.js re-exports every name, so callers keep requiring queueLogic.js.
// Used by queueLogic.js (the facade) only.
// Tested in lib/__tests__/queueSilent.test.ts, queueBlockers.test.ts, queueOrchestrator.test.ts and
// queueNoAgent.test.ts (through queueLogic.js).
// =============================================================

const { estimate, ageText, cutText, openBlockOf, STUCK_BLOCK_CODES, stuckBlockOf } = require('./base.js');
const { blockInterval } = require('./select.js');
const AT = require('./attempt.js');
const TK = require('../timeCost.js');

/** The fields `info` shows by default (summary), in this order. */
const INFO_FIELD = [
  'id',
  'title',
  'status',
  'class',
  // The coding client that runs the task (CX-0a); only shown when set, so a default task looks as before.
  'client',
  'domain',
  'project',
  'feature',
  'batched',
  'branch',
  'migr_block',
  'head_start',
  'started',
  'delivered',
  'done',
  'depends_on',
  'waiting_on',
  'fixes',
  'owned_files',
  'owner_db',
  'scratchpad',
  'review_package',
];

/**
 * The value of a field, also with a dot (`cost.usd`, `result.line`). undefined when it does not exist. `cost` and its
 * parts of a task run in a client that reports no token use are "not measured" (CLW-4), never an older stored $0.
 */
function infoField(o, field) {
  if (/^cost(?:\.|$)/.test(String(field)) && require('../costMeasures.js').usageNotMeasured(o))
    return require('../costMeasures.js').NOT_MEASURED;
  let v = o;
  for (const chunk of String(field).split('.')) {
    if (v == null || typeof v !== 'object' || !(chunk in v)) return undefined;
    v = v[chunk];
  }
  return v;
}

/** One field as text: strings raw (so they can be used in a shell), everything else as compact JSON. */
function infoValueText(v) {
  if (v === undefined) return '';
  return typeof v === 'string' ? v : JSON.stringify(v);
}

/**
 * Summary default view of one task (`queue.mjs info <id>`): one field per line, the mission and remarks shortened.
 * `fixedBy` (lib/fixLinks.fixedBy) lists the fix tasks that name this one in `fixes`. `costEstimate` (lib/costEstimate.js
 * calibratedCost) adds the line "estimate: 39 min · ~$2.4 (measured, class+size, n=7)".
 * `minutes` (lib/queueSchedule.js shownMinutes) is the measured time for it; without it the plain estimate.
 * `delivery` (lib/shipState.js deliveryNow) is how far a finished task has come: merged here, on GitHub, CI passed.
 */
function infoView(o, { fixedBy = [], costEstimate = null, minutes = null, delivery = null } = {}) {
  const out = [];
  const min = minutes ?? estimate(o);
  // The human summary right after the title, and the links (plan, sources with roles and anchors, the origin
  // `source`; roadmap 2c4 and 0p2 B5) after the summary fields (lib/taskDescription.js infoLines).
  const extra = require('../taskDescription.js').infoLines(o);
  for (const f of INFO_FIELD) {
    const v = o[f];
    if (v == null || (Array.isArray(v) && !v.length)) {
      if (f === 'title') out.push(...extra.description);
      continue;
    }
    out.push(
      `${f}: ${Array.isArray(v) ? v.join(', ') : f === 'head_start' ? String(v).slice(0, 12) : v}`,
    );
    if (f === 'title') out.push(...extra.description);
  }
  out.push(...extra.links);
  // CLW-4: a task run in a client that reports no token use (lib/costMeasures.js usageNotMeasured) has no measured
  // cost: its estimate gets no ~$ (the class median is other clients' cost), and its cost line says not measured.
  const CM = require('../costMeasures.js');
  const unmeasured = CM.usageNotMeasured(o);
  // CLIENT-USAGE-COST-1: the tokens a launched run recorded on its attempts are named; the $ stays not measured.
  const recorded = unmeasured ? CM.recordedUsage(o) : null;
  if (unmeasured && costEstimate)
    out.push(`estimate: ${require('../startChecks.js').estimateText(o, min)} · cost ${CM.notMeasuredText(unmeasured, recorded)}`);
  else if (costEstimate && Number.isFinite(costEstimate.usd))
    out.push(
      // A D or D+ without its own size counts 30 content minutes: said as a guess (PS-3, lib/startChecks.js).
      `estimate: ${require('../startChecks.js').estimateText(o, min)} · ~$${costEstimate.usd} (` +
        (costEstimate.source === 'measured'
          ? `measured, ${costEstimate.basis}, n=${costEstimate.n})`
          : 'model, too little measured data)'),
    );
  if (fixedBy.length) out.push(`fixed by: ${fixedBy.join(', ')}`);
  // GRANT-TIER-1: the protected files the mission named at add (receive decides them from the diff).
  if (Array.isArray(o.named_protected) && o.named_protected.length) {
    const np = require('../grantDecision.js').namedProtectedLine(o);
    if (np) out.push(np);
  }
  // The finish line (lib/doneCheck.js), locked once the task has started.
  if (typeof o.done_when === 'string' && o.done_when.trim()) out.push(`done_when: ${o.done_when.trim()}`);
  const accept = require('../doneCheck.js').acceptanceList(o);
  if (accept.length) out.push(`acceptance: ${accept.map((c, i) => `${i + 1}) ${c}`).join(' ')}`);
  // The wiring spec's items (lib/wiringItems.js): done waits for the open ones.
  if (Array.isArray(o.wiring) && o.wiring.length) {
    const WI = require('../wiringItems.js');
    const open = WI.openItems(o).length;
    out.push(`wiring: ${open} open of ${o.wiring.length}${open ? ` (done waits; ravenseat wiring ${o.id} closes them)` : ''}`);
    for (const l of WI.itemLines(o)) out.push(`  ${l}`);
  }
  if (o.result?.line) out.push(`result: ${o.result.line}`);
  if (delivery) out.push(`delivery: ${delivery}`);
  if (o.plugin_model || o.review_choice) out.push(...require('../pluginDecide.js').choiceLines(o));
  if (unmeasured && (o.cost || o.status === 'done' || recorded)) out.push(`cost: ${CM.notMeasuredText(unmeasured, recorded)}`);
  else if (o.cost)
    out.push(
      `cost: $${o.cost.usd} (${o.cost.agents?.length ?? 0} agent(s), ${o.cost.turns ?? '?'} turns)`,
    );
  if (o.findings) out.push(`findings: H=${o.findings.H} M=${o.findings.M} L=${o.findings.L}`);
  const bonus = Array.isArray(o.bonus) ? o.bonus : [];
  if (bonus.length)
    out.push(`bonus: ${bonus.length} (last ${bonus[bonus.length - 1].time})`);
  const mark = Array.isArray(o.remarks) ? o.remarks : [];
  if (mark.length)
    out.push(`remarks: ${mark.length}; last: ${cutText(mark[mark.length - 1], 160)}`);
  if (o.mission) out.push(`mission: ${cutText(String(o.mission).replace(/\s+/g, ' '), 200)}`);
  out.push('One field: ravenseat info <id> --field <name> (also cost.usd, result.line).');
  return out;
}

// The age is written with ageText (above), same format as in show.
const ACTIVE_STATUSES = ['running', 'picked', 'review'];

/**
 * The active tasks (running, picked, review) as short lines: id, status, class, branch, migration block,
 * head_start and age (from start/pick; for review also the time since delivery).
 */
function activeLines(queue, now = Date.now()) {
  const rows = (queue?.tasks ?? []).filter((o) => ACTIVE_STATUSES.includes(o.status));
  if (!rows.length) return ['No active tasks (running, picked, review).'];
  return rows.map((o) => {
    const from = Date.parse(o.started ?? o.picked_at ?? '');
    const vendorList =
      o.status === 'review' && o.delivered
        ? `, delivered ${ageText(now - Date.parse(o.delivered))} ago`
        : '';
    return (
      `${o.id}  ${o.status}  ${o.class}  ${o.branch ?? '-'}  migr ${o.migr_block ?? '-'}  ` +
      `head ${o.head_start ? String(o.head_start).slice(0, 8) : '-'}  age ${Number.isNaN(from) ? '?' : ageText(now - from)}${vendorList}` +
      `${o.picked_by ? `  picked by ${o.picked_by}` : ''}`
    );
  });
}

/**
 * Tracks marked running that no agent is working on. `fill` and `start` only MARK a track as running; the orchestrator
 * must start the agent from the "Start these in the SAME turn" lines. When fill runs where nobody reads its output (a
 * `merge` in the background, a script that chains several merges), the track stays "running" with no agent, and the
 * queue stalls without any error. A real agent runs `prepare-track` within minutes, and that checks the branch out in
 * its worktree. So: running, older than `graceMin`, no worktree has the branch, and no track-result.md = no agent.
 * Picked tasks and cloud sessions are left out (they have no local worktree). `worktreeBranches` is a Set of branch
 * names, `hasReport(o)` says whether the track has delivered.
 */
const NO_AGENT_GRACE_MIN = 15;

/**
 * The grace time in minutes before NO AGENT: limits.noAgentMin (`ravenseat limit noAgentMin <n>`), otherwise
 * NO_AGENT_GRACE_MIN. 0 turns the check off. A stricter project sets 5: a real agent runs prepare-track within minutes.
 */
function noAgentMinFor(queue) {
  const raw = queue?.limits?.noAgentMin;
  const v = Number(raw);
  return raw != null && Number.isFinite(v) && v >= 0 ? v : NO_AGENT_GRACE_MIN;
}

function startedWithoutAgent(
  queue,
  { worktreeBranches, hasReport = () => false, now = Date.now(), graceMin = noAgentMinFor(queue) } = {},
) {
  if (!(graceMin > 0)) return [];
  const branches = worktreeBranches ?? new Set();
  return (queue?.tasks ?? [])
    .filter((o) => o.status === 'running' && !o.picked_by && !o.cloud && o.branch)
    // From the last resume too: a resumed agent gets the same minutes to check its branch out again.
    .map((o) => ({ o, from: Math.max(...[Date.parse(o.started ?? ''), require('./resume.js').resumedMs(o)].filter(Number.isFinite)) }))
    .filter(({ from }) => Number.isFinite(from) && now - from >= graceMin * 60_000)
    .filter(({ o }) => !branches.has(o.branch) && !hasReport(o))
    .map(({ o, from }) => ({ id: o.id, branch: o.branch, migr_block: o.migr_block ?? null, age_ms: now - from }));
}

/**
 * Does this report belong to the current start? One from before the start (the task was put back and filled again) says
 * nothing about the agent now, so it must not turn the warnings off. The same idea as assessDelivery.
 */
function reportWrittenSinceStart(o, report) {
  if (!report) return false;
  const started = watchedSince(o);
  return !Number.isFinite(started) || report.mtimeMs > started;
}

/**
 * Does this report end the watch on the track: written since the start and, when its text is known, a delivery
 * (lib/logic/resume.js deliverySignal: the first line is RESULT status=DONE|PARTIAL). HF2-PULSE (B1b): a report with a
 * heading first or status=BLOCKED gets no RECEIVE, so it must not turn the SILENT and SPINNING warnings off either: the
 * track then held its slot and files with no line at all. A report object without text is judged by its time only.
 */
function reportSinceStart(o, report) {
  if (!reportWrittenSinceStart(o, report)) return false;
  return typeof report.text !== 'string' || !!require('./resume.js').deliverySignal(report.text);
}

/**
 * HF2-PULSE (B1b): a report written since the start that is not a delivery (no RESULT status=DONE|PARTIAL first line),
 * as { path, first, status } (first: its first non-empty line, cut; status: what a RESULT line elsewhere in it says, or
 * null), so the pulse can name it. null for no report, an older one, one without text, or a delivery.
 */
function reportNotDelivery(o, report) {
  if (!reportWrittenSinceStart(o, report) || typeof report.text !== 'string') return null;
  if (require('./resume.js').deliverySignal(report.text)) return null;
  const first = report.text.split(/\r?\n/).find((l) => l.trim() !== '')?.trim() ?? '';
  const status = require('./results.js').parseResult(report.text)?.status ?? null;
  return { path: report.path ?? null, first: cutText(first, 80), status };
}

/** A round is prepared or working: the last attempt has not ended (ravenseat receive and a close end it). */
function roundOpen(o) {
  const x = AT.current(o);
  return !!x && x.state !== 'ended';
}

/**
 * When the work now under way began: the start, the last resume (a continued round opens no attempt) or the open round,
 * whichever is latest. NaN when none is known.
 */
function watchedSince(o) {
  const times = [Date.parse(o?.started ?? ''), require('./resume.js').resumedMs(o), roundOpen(o) ? Date.parse(AT.current(o).reserved ?? '') : NaN]
    .filter(Number.isFinite);
  return times.length ? Math.max(...times) : NaN;
}

/** Can this task go silent: running, or in review with a round under way (the agent of a new round can hang too). */
const silentWatched = (o) => o.status === 'running' || (o.status === 'review' && roundOpen(o));

/**
 * The attempts no agent ever took: ravenseat fill and ravenseat resume reserve an attempt, and the start row from the time log turns it
 * into running (lib/logic/attempt.js). A reservation older than `graceMin`, with no commit or report since it was made,
 * was never started. This also sees what startedWithoutAgent cannot: a round on a task still in review, and an old
 * worktree that holds the branch. A task waiting for review has its attempt ended by receive, so it never shows here.
 * Only with evidence that the start hook works: a client with hooks, and at least one start row in the log. An agent
 * whose rows have no label yet could be this one, so it holds the warning back until it is labelled or has stopped.
 * AGY-FOREGROUND-1: a run that was prepared as a command of its own (`prepared`, lib/clientLaunch.js) needs no such evidence:
 * its command marks the attempt launched, and no start row ever comes.
 * @param {object} queue
 * @param {{ rows?: object[]|(() => object[]), reportOf?: (o: object) => object|null,
 *   lastCommitMs?: (o: object) => number|null, now?: number, graceMin?: number }} [options]
 */
function reservedWithoutAgent(
  queue,
  { rows = [], reportOf = () => null, lastCommitMs = () => null, now = Date.now(), graceMin = noAgentMinFor(queue) } = {},
) {
  if (!(graceMin > 0)) return [];
  /** From when its agent should have come: the reservation, or the moment its command was run. No time: never. */
  const since = (x) => {
    const ms = Date.parse(x.prepared?.taken ?? x.reserved);
    return Number.isFinite(ms) ? ms : Infinity;
  };
  const old = (queue?.tasks ?? []).filter((o) => {
    const x = AT.current(o);
    return (
      ['running', 'review'].includes(o.status) && !o.picked_by && !o.cloud && o.branch &&
      x?.state === 'reserved' && (x.prepared || x.guard?.hooks === true) && now - since(x) >= graceMin * 60_000
    );
  });
  if (!old.length) return [];
  const log = typeof rows === 'function' ? rows() : rows;
  const starts = log.filter((r) => r?.event === 'start' && r.agent_id && TK.isBuildAgent(r.agent_type));
  if (!starts.length && !old.some((o) => AT.current(o).prepared)) return [];
  const labelled = new Set(log.filter((r) => r?.agent_id && r.track && !String(r.agent_id).startsWith(r.track)).map((r) => r.agent_id));
  const unknown = starts.filter((r) => !labelled.has(r.agent_id));
  const out = [];
  for (const o of old) {
    const x = AT.current({ attempts: AT.deriveRunning(o.attempts, log, { taskId: o.id }).attempts });
    if (x?.state !== 'reserved') continue;
    const from = since(x);
    const later = unknown.map((r) => Date.parse(r.time)).some((ms) => Number.isFinite(ms) && ms >= from);
    if (!x.prepared && (!starts.length || later)) continue;
    const report = reportOf(o);
    if (report && report.mtimeMs > from) continue;
    if (Number(lastCommitMs(o)) > from) continue;
    const round = x.round ?? 0;
    out.push({
      id: o.id,
      branch: o.branch,
      migr_block: o.migr_block ?? null,
      age_ms: now - from,
      // A round after a delivery is started with ravenseat resume; a first start that never ran goes back in the queue.
      ...(round > 0 || o.status === 'review'
        ? { prepared: true, round, reason: (o.resumed ?? []).at(-1)?.reason ?? 'context' }
        : {}),
    });
  }
  return out;
}

/** Everything no agent works on: startedWithoutAgent and reservedWithoutAgent, each task once. */
function noAgentTracks(queue, { worktreeBranches, reportOf = () => null, rows = [], lastCommitMs, activityMs = null, now = Date.now() } = {}) {
  const first = startedWithoutAgent(queue, {
    worktreeBranches,
    // Any report since the start, a delivery or not: an agent did run, so "no agent started" would be wrong.
    hasReport: (o) => reportWrittenSinceStart(o, reportOf(o)),
    now,
  });
  const seen = new Set(first.map((x) => x.id));
  const all = [...first, ...reservedWithoutAgent(queue, { rows, reportOf, lastCommitMs, now }).filter((x) => !seen.has(x.id))];
  // PULSE-AGENT-1 (FR-76): before a track is called dead, its last sign of life (a commit, the worktree that holds
  // the branch, the track folder, the time log, the transcript; lib/trackActivity.js) must be older than the start or
  // round. TEST-POOL-1 and PICK-FACADE-1 were working 16 min after start when the line said "set waiting".
  if (typeof activityMs !== 'function' || !all.length) return all;
  const byId = new Map((queue?.tasks ?? []).map((o) => [o.id, o]));
  return all.filter((x) => {
    const o = byId.get(x.id);
    let ms = null;
    try {
      ms = o ? Number(activityMs(o)) : null;
    } catch {
      ms = null; // unknown: the line stays
    }
    // A sign of life since the start counts only while it is fresh: an agent that wrote once and then died before its
    // worktree existed was hidden for good (audit P0-11, 11.12). Older than NO_AGENT_GRACE_MS: the line comes back.
    return !(Number.isFinite(ms) && ms > now - x.age_ms && ms > now - NO_AGENT_GRACE_MS);
  });
}
const NO_AGENT_GRACE_MS = 15 * 60 * 1000;

/** The warning lines for `noAgentTracks` (show, orchestrator pulse). Empty list when all is well. */
function withoutAgentLines(list) {
  const started = (list ?? []).filter((x) => !x.prepared);
  const rounds = (list ?? []).filter((x) => x.prepared);
  return [
    ...(started.length
      ? [
          `STARTED WITHOUT AGENT (${started.length}): marked running, but no agent has started and there is no report from this start. ` +
            'fill or start marked them and the agents were never started (was fill run where nobody read the output?). ' +
            'For each: ravenseat set <id> waiting, then ravenseat fill --ids <id> and start what it lists in the SAME turn ' +
            '(fill checks the migration block again).',
          ...started.map(
            (x) =>
              `  ${x.id}  ${x.branch}  running for ${ageText(x.age_ms)}${x.migr_block ? `  migr ${x.migr_block}` : ''}`,
          ),
        ]
      : []),
    ...(rounds.length
      ? [
          `ROUND WITHOUT AGENT (${rounds.length}): a new round was prepared, but no agent has started it, and the task holds its slot. ` +
            'Run ravenseat fill --only-rounds --scratchpad <folder> (it prints the agent line of every prepared round and starts nothing new), ' +
            'or for one task the ravenseat resume below (it makes the same round again and prints the agent line), and start those agents in the SAME turn.',
          ...rounds.map((x) => `  ${x.id}  round ${x.round}, prepared ${ageText(x.age_ms)} ago: ravenseat resume ${x.id} --reason ${x.reason}`),
        ]
      : []),
  ];
}

/** Tasks waiting on a cancelled task never start, and nothing else says why. Direct dependencies only. */
function waitingOnCancelled(queue) {
  const tasks = queue?.tasks ?? [];
  const cancelled = new Set(tasks.filter((o) => o.status === 'cancelled').map((o) => o.id));
  return tasks
    .filter((o) => o.status === 'waiting')
    .flatMap((o) => (o.depends_on ?? []).filter((d) => cancelled.has(d)).map((dep) => ({ id: o.id, dep })));
}

function waitingOnCancelledLines(list) {
  if (!list?.length) return [];
  return [
    `Waiting on a cancelled task (${list.length}): these never start. Change the dependency with ravenseat edit <id> --json '{"depends_on":[...]}', or cancel them:`,
    ...list.map((x) => `  ${x.id}  waits on ${x.dep}`),
  ];
}

// ---- Silent tracks and blocker reasons ----------------------------------------------------------------------

/**
 * Silent tracks ("SILENT"): running, an agent has the branch checked out in a worktree (so not STARTED WITHOUT
 * AGENT), but no sign of life for `limitMin` minutes. The sign of life is measured by the caller (queue.mjs and the
 * board server, with lib/trackActivity.js) as the newest of: the last commit on the branch, the newest mtime in the
 * worktree, the track folder in the scratchpad and the agent transcript. `lastActivity` maps id -> that time in ms
 * (missing = nothing found). The start time counts as activity too, so a new track always gets the whole limit.
 * Picked tasks, cloud sessions and delivered tracks (track-result.md) are left out. limits.silentMin sets the limit
 * (`ravenseat limit silentMin <n>`, 0 = off). `sleptMs(from, to)`: the time the machine slept in between, which is no
 * silence (SLEEP-GAP-1, lib/sleepGap.js sleptIn).
 */
const SILENT_DEFAULT_MIN = 20;
/** How long a track is silent before it becomes a decision card: a short stop is the orchestrator's, not the owner's. */
const SILENT_CARD_MIN = 60;

/** The silence limit in minutes: limits.silentMin, otherwise the default. 0 turns the check off. */
function silentMinFor(queue) {
  const raw = queue?.limits?.silentMin;
  const v = Number(raw);
  return raw != null && Number.isFinite(v) && v >= 0 ? v : SILENT_DEFAULT_MIN;
}

/** The tracks the silence check measures: running, not picked or cloud, with a branch some worktree has checked out. */
function silentCandidates(queue, worktreeBranches) {
  const branches = worktreeBranches ?? new Set();
  return (queue?.tasks ?? []).filter(
    (o) => silentWatched(o) && !o.picked_by && !o.cloud && o.branch && branches.has(o.branch),
  );
}

function silentTracks(
  queue,
  { worktreeBranches, lastActivity = {}, hasReport = () => false, now = Date.now(), limitMin, sleptMs = () => 0 } = {},
) {
  const limit = limitMin ?? silentMinFor(queue);
  if (!(limit > 0)) return [];
  const activity = lastActivity instanceof Map ? Object.fromEntries(lastActivity) : (lastActivity ?? {});
  return silentCandidates(queue, worktreeBranches)
    .map((o) => {
      const started = watchedSince(o);
      const seen = Number(activity[o.id]);
      const last = Math.max(
        Number.isFinite(started) ? started : -Infinity,
        Number.isFinite(seen) ? seen : -Infinity,
      );
      return { o, last, silent: Number.isFinite(last) ? now - last - sleptMs(last, now) : NaN };
    })
    .filter(({ silent }) => silent >= limit * 60_000)
    .filter(({ o }) => !hasReport(o))
    .map(({ o, last, silent }) => ({
      id: o.id,
      branch: o.branch,
      last_activity: new Date(last).toISOString(),
      silent_ms: silent,
    }));
}

/** TRACK-NO-KILL-1: the tool call a silent track got no answer to (cli/tracks.mjs findSilent), or '' when there is none. */
function unansweredText(x) {
  const c = x?.unanswered;
  if (!c) return '';
  return `${c.tool} call${c.command ? ` "${c.command}"` : ''} has no result after ${ageText(c.waited_ms)}, may be waiting for a permission dialog`;
}

/** The warning lines for `silentTracks` (show, orchestrator pulse). Empty list when all is well. */
function silentLines(list) {
  if (!list?.length) return [];
  return [
    `SILENT (${list.length}): running with an agent worktree, but no commit, file change or transcript write for a ` +
      'while (the agent may have hung or run out of context). For each: check the track (its worktree and ' +
      'transcript), then ravenseat resume <id> --reason context and start the new agent, or stop it (ravenseat set <id> waiting; ' +
      'ravenseat block <id> silent records why).',
    // `snapshot`: the evidence file cli/tracks.mjs findSilent wrote for this silence (lib/silentSnapshot.js).
    ...list.map(
      (x) => `  ${x.id}  ${x.branch}  silent for ${ageText(x.silent_ms)}${x.unanswered ? `  ${unansweredText(x)}` : ''}${x.snapshot ? `  evidence: ${x.snapshot}` : ''}`,
    ),
  ];
}

/**
 * The blocker reasons: one fixed table, so `ravenseat blockers` and the board's statistics can cluster on them. A task has
 * `blocks: [{ code, from, to?, note? }]`, with at most one open (no `to`). `ravenseat block` / `ravenseat unblock` set them by hand;
 * `ravenseat merge` opens merge-conflict, merge-guard, merge-stopped or gate-red when it stops, and closes the open one after a merge.
 */
const BLOCK_CODES = [
  { code: 'merge-conflict', text: 'the merge hit a real conflict' },
  { code: 'merge-guard', text: 'the merge guard stopped it (protected paths)' },
  { code: 'merge-stopped', text: 'the merge step stopped without a conflict (identity guard, validation)' },
  { code: 'merge-hold', text: 'a merge hook requested a hold (exit 2; resolve the question and continue with merge --resume)' },
  { code: 'gate-red', text: 'the gates or the done command failed' },
  { code: 'context', text: 'the agent ran out of context' },
  { code: 'quota', text: 'the usage quota or budget stopped it' },
  { code: 'owner-question', text: 'waiting on an owner answer' },
  { code: 'track-question', text: 'the track delivered and asks the owner something' },
  { code: 'dependency', text: 'waiting on another task' },
  { code: 'no-agent', text: 'marked running without an agent' },
  { code: 'silent', text: 'the agent went silent' },
  { code: 'secret-found', text: 'receive found a possible secret in the track\'s commits' },
  { code: 'user-hook', text: 'your own hook stopped the merge (before.merge) or the start (worktree.created)' },
  { code: 'other', text: 'something else (say what in the note)' },
];
const BLOCK_NOTE_MAX = 200;

// openBlockOf, STUCK_BLOCK_CODES and stuckBlockOf live in base.js, so the start rules (conflicts.js blockerParts) can
// read them without a require cycle; they are exported from here as before.

/**
 * Opens a block on the task (mutates `o`). An open block with another code is closed at the same moment, so a task has
 * at most one open block; the same code again keeps the open one and its start (a new note replaces the old).
 * @returns {{ block: object, closed: object|null, kept: boolean } | { error: string }}
 */
function openBlock(o, code, { now = Date.now(), note = null } = {}) {
  if (!BLOCK_CODES.some((b) => b.code === code))
    return { error: `unknown blocker code ${code} (${BLOCK_CODES.map((b) => b.code).join(', ')})` };
  const text = note == null ? '' : String(note).replace(/\s+/g, ' ').trim().slice(0, BLOCK_NOTE_MAX);
  const open = openBlockOf(o);
  if (open && open.code === code) {
    if (text) open.note = text;
    return { block: open, closed: null, kept: true };
  }
  const at = new Date(now).toISOString();
  if (open) open.to = at;
  const block = { code, from: at, ...(text ? { note: text } : {}) };
  o.blocks = [...(Array.isArray(o.blocks) ? o.blocks : []), block];
  return { block, closed: open, kept: false };
}

/** Closes the open block on the task (mutates `o`). @returns the closed block, or null when none was open. */
function closeBlock(o, { now = Date.now() } = {}) {
  const open = openBlockOf(o);
  if (!open) return null;
  open.to = new Date(now).toISOString();
  return open;
}

/**
 * Closes the open block of a task that goes done (setStatus; mutates `o`), at the time it really ended (openBlockEnd),
 * so the closed block counts the same time as the statistics give one left open. @returns the closed block, or null.
 */
function closeBlockAtDone(o, { now = Date.now() } = {}) {
  const from = Date.parse(openBlockOf(o)?.from ?? '');
  return closeBlock(o, { now: Number.isFinite(from) ? openBlockEnd(o, from, now) : now });
}

/**
 * STATS-MEASURE-1 (B2): where a block left open on a done task really ended: the first step the task took out of the
 * blocked state after the block opened (a fix round or a continuation, `resumed[].time`; a new attempt reserved or
 * started; a new delivery, receive or review, `delivered` / `t_receive` / `review_at`), and at the latest its done time.
 * Before, only merge closed blocks, so a `set done` or a bulk done left gate-red and track-question blocks open, and they
 * counted up to the done time (most had a fix round started seconds after the block). Pure.
 * @param {object} o the done task
 * @param {number} from the block's start (ms)
 * @param {number} finished the task's done time (ms)
 * @returns {number} ms
 */
function openBlockEnd(o, from, finished) {
  let end = finished;
  const step = (x) => {
    const t = Date.parse(x ?? '');
    if (Number.isFinite(t) && t > from && t < end) end = t;
  };
  for (const r of Array.isArray(o?.resumed) ? o.resumed : []) step(r?.time);
  for (const a of Array.isArray(o?.attempts) ? o.attempts : []) {
    step(a?.reserved);
    step(a?.started);
  }
  step(o?.delivered);
  step(o?.t_receive);
  step(o?.review_at);
  return end;
}

/**
 * Per code: how many blocks overlap the last `days` days and the blocked time inside that window (an open block counts
 * up to now; one left open on a done task up to openBlockEnd). `median` and `largest` are of the single blocks, since one
 * block can be nearly all of the sum. Sorted by time, then count; codes without blocks are left out.
 * @returns {{ code: string, count: number, ms: number, open: number, median: number, largest: number }[]}
 */
function blockerSummary(queue, { now = Date.now(), days = 7 } = {}) {
  const windowFrom = now - days * 86_400_000;
  const per = new Map();
  const times = new Map();
  for (const o of queue?.tasks ?? []) {
    // A block left open on a finished task stops counting at the task's first step out of it (openBlockEnd), at the
    // latest when the task was done (it no longer blocks anything).
    const finished = o?.status === 'done' && o.done ? Date.parse(o.done) : NaN;
    for (const b of Array.isArray(o?.blocks) ? o.blocks : []) {
      const from = Date.parse(b?.from ?? '');
      const cancelled = o?.status === 'cancelled';
      const open = !b?.to && !Number.isFinite(finished) && !cancelled;
      const to = b?.to ? Date.parse(b.to) : Number.isFinite(finished) ? openBlockEnd(o, from, finished) : cancelled ? from : now;
      if (!Number.isFinite(from) || !Number.isFinite(to) || to < windowFrom || from > now) continue;
      const r = per.get(b.code) ?? { code: b.code, count: 0, ms: 0, open: 0 };
      r.count += 1;
      const ms = Math.max(0, Math.min(to, now) - Math.max(from, windowFrom));
      r.ms += ms;
      times.set(b.code, [...(times.get(b.code) ?? []), ms]);
      if (open) r.open += 1;
      per.set(b.code, r);
    }
  }
  const { median } = require('../queueStatistics.js'); // on use: it requires queueLogic.js, which requires this file
  for (const [code, r] of per) Object.assign(r, { median: median(times.get(code)), largest: Math.max(...times.get(code)) });
  return [...per.values()].sort((x, y) => y.ms - x.ms || y.count - x.count || x.code.localeCompare(y.code));
}

/** ageText, with the hours of a part day from 48 hours on: "4 d 17 h", where ageText says "4 d". */
function blockedText(ms) {
  const hours = Math.floor(Math.round(ms / 60_000) / 60);
  return hours >= 48 && hours % 24 ? `${ageText(ms)} ${hours % 24} h` : ageText(ms);
}

/** `ravenseat blockers` as text lines. */
function blockerLines(summary, { days = 7 } = {}) {
  if (!summary?.length) return [`No blockers recorded in the last ${days} days.`];
  return [
    `Blockers in the last ${days} days (count, blocked time, median and largest block; top first):`,
    ...summary.map(
      (r) =>
        `  ${r.code.padEnd(15)} ${String(r.count).padStart(3)}  ${blockedText(r.ms)}` +
        `${r.count > 1 ? `  (median ${blockedText(r.median)}, largest ${blockedText(r.largest)})` : ''}${r.open ? `  (${r.open} open)` : ''}`,
    ),
  ];
}

/** Highest used number in the queue's migration blocks ("3600–3609" → 3609). */
function highestBlockNr(queue) {
  let max = 0;
  for (const o of queue?.tasks ?? []) {
    // Via blockInterval, so a hyphen or a short end number ("3450–59") is read the same way as in takenBlocks.
    const b = blockInterval(o.migr_block);
    if (b) max = Math.max(max, b.to);
  }
  return max;
}

/**
 * Guard for `next-migr <n>`: refuses to go backward (below the current next_migr) and down into a used number (highest
 * migration file in the series or highest assigned block). `taken` (takenBlocks) also refuses a number inside a taken
 * block, e.g. a block moved by hand that only stands in the prompt file. Returns { ok, error } (error = null when ok).
 */
function nextMigrGuard({ now, new: fresh, highestFile = 0, highestBlock = 0, taken = [] }) {
  if (!Number.isInteger(fresh) || fresh <= 0)
    return { ok: false, error: `invalid number "${fresh}" (integer above 0)` };
  if (Number.isInteger(now) && fresh < now)
    return { ok: false, error: `${fresh} is backward (next_migr is ${now}); the queue never goes backward` };
  const used = Math.max(highestFile || 0, highestBlock || 0);
  if (fresh <= used)
    return {
      ok: false,
      error: `${fresh} is not above the highest used number ${used} (migration file ${highestFile || 0}, block ${highestBlock || 0})`,
    };
  const inside = taken.find((t) => t.from <= fresh && t.to >= fresh);
  if (inside)
    return {
      ok: false,
      error: `${fresh} lies in a taken block ${inside.from}–${inside.to} (${inside.source})`,
    };
  return { ok: true, error: null };
}

module.exports = {
  infoField,
  infoValueText,
  infoView,
  activeLines,
  NO_AGENT_GRACE_MIN,
  noAgentMinFor,
  startedWithoutAgent,
  reportSinceStart,
  reportWrittenSinceStart,
  reportNotDelivery,
  reservedWithoutAgent,
  noAgentTracks,
  withoutAgentLines,
  waitingOnCancelled,
  waitingOnCancelledLines,
  SILENT_DEFAULT_MIN,
  SILENT_CARD_MIN,
  silentMinFor,
  silentCandidates,
  silentWatched,
  roundOpen,
  silentTracks,
  silentLines,
  unansweredText,
  BLOCK_CODES,
  STUCK_BLOCK_CODES,
  openBlockOf,
  stuckBlockOf,
  openBlock,
  closeBlock,
  closeBlockAtDone,
  blockerSummary,
  openBlockEnd,
  blockerLines,
  highestBlockNr,
  nextMigrGuard,
};
