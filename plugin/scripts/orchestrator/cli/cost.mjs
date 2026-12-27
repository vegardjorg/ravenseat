// =============================================================
// cli/cost.mjs: the budget and capacity commands: forecast, limit, capacity, cost and calibrate.
//
// forecast (Monte Carlo on the throughput), limit (show or set the limits), capacity (the weekly quota: use, pace,
// calibration and an optional credit note), cost (measured cost per task and USD per merged change) and calibrate (per class:
// actual against estimated minutes, the suggested weight and the median USD).
//
// Why a module: queue.mjs was one file of about 6,300 lines. It is now a thin entry point (the usage comment and the
// dispatch on the command word) plus the modules in cli/. The code was moved as it was: same output, exit codes and files.
//
// Used by: queue.mjs (dispatch).
// Tested in: lib/__tests__/queueForecast.test.ts, queueLoadLimit.test.ts, queueNight.test.ts, costEstimate.test.ts, queuePlan.test.ts,
//   costMeasureEffects.test.ts (the expected against measured block), costMeasures.test.ts (`cost --by-model`).
// =============================================================

import fs from 'node:fs';
import path from 'node:path';
import {
  a, BASE, CE, CH, CLI, CONFIG, cut, D, die, edit, FC, FOLDER, git, HELP, L, MAIN_TREE, positional, read, readPlans, require, TK,
  val, WIDTH,
} from './context.mjs';
import {
  dailyUsageFor, measureLoad, measurementLine, measureTask, readTimeLog, saveMeasurement, sinceTime,
} from './tracks.mjs';
import { agentsBySession, TR, TRANSCRIPTS } from './events.mjs';
import { guardWeakening, logWeakened } from './settings.mjs';

const ES = require('./lib/eventStatistics.js');
const CM = require('./lib/costMeasures.js');
const UL = require('./lib/usageLimit.js');
const TT = require('./lib/turnTools.js');
const SX = require('./lib/statisticsSections.js');

/** `ravenseat forecast` (the usage is at the top of queue.mjs). */
export function cmdForecast() {
  // ---- Monte Carlo forecast: when are the remaining tasks done (lib/queueForecast.js) ----
  const days = a.includes('--days') ? Number(val('--days')) : FC.WINDOW_DAYS;
  if (!Number.isInteger(days) || days < 1 || days > 365) die('--days must be a whole number 1-365');
  const project = a.includes('--project') ? val('--project') : null;
  if (a.includes('--project') && (!project || project.startsWith('--')))
    die('--project requires a project id (ravenseat projects)');
  const queue = read();
  if (project && project !== L.WITHOUT_PROJECT && !Object.hasOwn(queue.projects ?? {}, project))
    die(`Unknown project ${project} (ravenseat projects).`);
  // QUEUE_FORECAST_SEED gives a fixed random sequence (tests); otherwise Math.random.
  const seed = process.env.QUEUE_FORECAST_SEED;
  // With the archive (a read-only view): done tasks move there after some days, and the pace is mostly theirs.
  const joined = require('./lib/queueArchive.js').withArchive(queue, FOLDER);
  const got = FC.queueForecast(joined, {
    project,
    days,
    rng: seed ? FC.seededRandom(Number(seed)) : undefined,
  });
  const f = FC.archiveUnread(queue, joined, FOLDER) ? FC.withoutArchive(got) : got;
  if (a.includes('--json')) console.log(JSON.stringify(f, null, 2));
  else console.log(FC.forecastText(f));
}

/** `ravenseat limit` (the usage is at the top of queue.mjs). */
export function cmdLimit() {
  const [, name, raw] = a;
  // The usage limit is not a number to set: the pause ends by itself at the reset, and this ends it early.
  if (name === 'usageLimit') {
    if (raw !== 'clear') die('limit usageLimit clear (lifts the pause at the usage limit)');
    UL.clear(FOLDER);
    console.log('The usage limit pause is lifted.');
    return;
  }
  if (name) {
    // Validated under the lock against the limits as they are now (maxDPlus at most maxConcurrent).
    // The value before (the same one the listing shows), so the change is the first line (finding #21: under load only
    // THE MACHINE IS FULL and the load history were seen, not whether the limit was set).
    const SV = require('./lib/settingsView.js');
    const shown = (queue) => SV.valueOf({ key: `limits.${name}` }, { config: CONFIG, queue });
    let before;
    const t = edit((queue) => {
      const r = L.parseLimit(name, raw, { ...L.DEFAULT_LIMITS, ...(queue.limits ?? {}) });
      if ('error' in r) die(r.error);
      // LIM-1 (stops 09.12, S3): a slot limit below what is in use now stops fill until the use drops, so it is
      // refused unless --below-use says it is on purpose. "off" (null) is never below.
      const below = belowUse(name, r.val, queue);
      if (below && !a.includes('--below-use'))
        die(
          `${name} ${r.val} is below what is in use now: ${below}. Fill starts nothing new for it until that drops.\n` +
            `To set it anyway: ${CLI} limit ${name} ${raw} --below-use`,
        );
      before = shown(queue);
      // The weakening rule of `settings set` (cli/settings.mjs): no limit row weakens a guard today, so this passes
      // through, but a limit that gets `weakens` in the registry needs --i-understand --by owner here too.
      const g = guardWeakening(`limits.${name}`, r.val, { queue, raw, confirmWith: `${CLI} limit ${name} ${raw}` });
      if (g.weak) logWeakened(g.row, g.now, r.val, g.by);
      queue.limits = { ...(queue.limits ?? {}), [name]: r.val };
      return r;
    });
    const was = L.limitText(name, before);
    const now = L.limitText(name, t.val);
    console.log(was === now ? `${name}: ${now} (unchanged)` : `${name}: ${was} -> ${now}`);
  }
  const queue = read();
  const g = { ...L.DEFAULT_LIMITS, ...(queue.limits ?? {}) };
  for (const n of L.LIMIT_NAME) console.log(`  ${n.padEnd(14)} ${L.limitText(n, g[n])}`);
  // The review WIP limit (JAM-3): the queue's value, otherwise maxConcurrent; "off" = no limit (maxReviewFor).
  const ownReview = Object.hasOwn(queue.limits ?? {}, 'maxReview');
  const review = require('./lib/settingsView.js').valueOf({ key: 'limits.maxReview' }, { config: CONFIG, queue });
  console.log(`  ${'maxReview'.padEnd(14)} ${L.limitText('maxReview', review)}${ownReview ? '' : ' (default: maxConcurrent)'}`);
  // SLOT-FREE-1: does review work being received or merged hold a run slot (default on; waiting review work never does).
  console.log(`  ${'reviewTakesSlot'.padEnd(14)} ${L.limitText('reviewTakesSlot', queue.limits?.reviewTakesSlot)}`);
  // The threshold for low parallelism (not a slot limit; default in queueDiagnose).
  console.log(`  ${'parallelThreshold'.padEnd(14)} ${D.thresholdFor(queue)}`);
  // The load limit (machine memory; the queue's value, otherwise queue.config.json) and the measurement now.
  console.log(`  ${'minFreeMemoryPct'.padEnd(14)} ${L.limitText('minFreeMemoryPct', L.minFreeMemoryFor(queue))}`);
  // The free memory at which all slots open (finding #40): the queue's value, otherwise queue.config.json, otherwise 40.
  const allSlots = require('./lib/settingsView.js').valueOf({ key: 'limits.allSlotsFreeMemoryPct' }, { config: CONFIG, queue });
  console.log(`  ${'allSlotsFreeMemoryPct'.padEnd(14)} ${L.limitText('allSlotsFreeMemoryPct', allSlots)}`);
  // The silence limit for running tracks (SILENT; 0 = off).
  const silentMin = L.silentMinFor(queue);
  console.log(`  ${'silentMin'.padEnd(14)} ${silentMin > 0 ? `${silentMin} min` : 'off'}`);
  // The grace time before NO AGENT (a track marked running that no agent took; 0 = off).
  const noAgentMin = L.noAgentMinFor(queue);
  console.log(`  ${'noAgentMin'.padEnd(14)} ${noAgentMin > 0 ? `${noAgentMin} min` : 'off'}`);
  const lm = measureLoad();
  console.log(
    `  load now: free memory ${lm.freeMemoryPct ?? '?'} %` +
      (lm.cpuPct != null ? `, CPU ${lm.cpuPct} % busy` : ''),
  );
  // The adaptive slot count (lib/loadSlots.js; loadGuard.adaptive in queue.config.json, QUEUE_LOAD_ADAPTIVE=off).
  const ls = L.loadSlotsFor(queue, lm);
  console.log(`  slots now: ${ls.active ? ls.text : `${ls.max} (adaptive off)`}`);
  const lg = L.loadGuard(queue, lm);
  if (lg.stop) console.log(lg.message);
  // When parallelism was limited and why, from the load rows of fill and start (lib/eventStatistics.js).
  for (const l of ES.loadLines(ES.loadStatistics(readTimeLog(), { from: Date.now() - 7 * 86_400_000, to: Date.now() + 1 }), 'last 7 days'))
    console.log(cut(l, WIDTH));
  const b = L.budgetGuard(queue, dailyUsageFor(queue));
  if (b.active) console.log(b.message);
  const night = L.nightGuard(queue);
  if (night.active) console.log(night.message);
  const usageStop = L.usageLimitGuard();
  if (usageStop) console.log(usageStop.message);
}

/**
 * What a new slot limit would be below right now (LIM-1), as text for the refusal, or null when it is at or above the
 * use (or "off", or a limit that is not a slot limit). The counts are the ones selectNext uses (L.spaceUse).
 * @returns {string|null}
 */
function belowUse(name, value, queue) {
  if (value == null || !Number.isFinite(Number(value))) return null;
  const use = L.spaceUse(queue);
  const n = Number(value);
  if (name === 'maxConcurrent' && n < use.agents) return `${use.agents} running`;
  if (name === 'maxDPlus' && n < use.dPlus) return `${use.dPlus} D+ running`;
  if (name === 'maxReview' && n < use.review) return `${use.review} in review (${use.reviewIds.join(', ')})`;
  if (name === 'maxPerDomain') {
    const [domain, most] = [...use.perDomain].sort((x, y) => y[1] - x[1])[0] ?? [null, 0];
    if (n < most) return `${most} in domain ${domain}`;
  }
  return null;
}

/** `ravenseat capacity` (the usage is at the top of queue.mjs). */
export function cmdCapacity() {
  // ---- Weekly quota on the subscription (lib/queueCapacity.js; reset and planName in config().capacity). Changes
  // are written under the lock in queue.json
  // (the field `capacity`); the view is read-only. ----
  const events = TK.usageEvents(readTimeLog());
  const time = val('--time');
  const now = time ? Date.parse(time) : Date.now();
  if (!Number.isFinite(now)) die('--time must be an ISO time, e.g. 2026-10-23T10:35+02:00');
  if (val('--calibrate') != null) {
    let percent = val('--calibrate');
    if (percent === 'auto') {
      // The status line (statusline.mjs) saves the last rate_limits it saw; use its 7-day percentage.
      const p = CH.observedPercent(CH.readObserved(FOLDER), { now });
      if (p.error) die(`--calibrate auto: ${p.error}. Give the percentage from Claude instead.`);
      percent = p.percent;
      console.log(`Calibration point from the status line: ${p.percent} % (seen ${p.age_min} min ago).`);
    }
    const r = edit((queue) => {
      const k = CH.calibrate(queue, { percent, events, now });
      if (k.error) die(k.error);
      queue.capacity = k.capacity;
      return k;
    });
    console.log(`Calibrated: usd_per_100 ${r.previous} → ${r.capacity.usd_per_100}.`);
    // The plan's percentage counts everything on the plan, and only local work is in the cost here.
    const recent = read().tasks.filter((o) => o.cloud?.started && now - Date.parse(o.cloud.started) < 7 * 86_400_000);
    if (recent.length) console.log(`Note: ${recent.length} cloud session task(s) ran in the last 7 days. Their use is in the plan's percentage but not in the local cost, so this figure can come out too high.`);
  }
  if (val('--set') != null) {
    const v = Number(val('--set'));
    if (!(v > 0))
      die(
        '--set must be a positive number (USD API equivalent in the time log per 100 % of weeklyQuota)',
      );
    edit((queue) => {
      queue.capacity = { ...(queue.capacity ?? {}), usd_per_100: Math.round(v) };
    });
  }
  if (val('--mode') != null) {
    const m = val('--mode');
    if (!['notice', 'cap', 'off'].includes(m)) die('--mode must be notice, cap or off');
    edit((queue) => {
      queue.capacity = { ...(queue.capacity ?? {}), mode: m };
    });
  }
  if (val('--cloud-credit') != null) {
    const left = Number(val('--cloud-credit'));
    const total = val('--total') != null ? Number(val('--total')) : undefined;
    const expires = val('--expires');
    if (!(left >= 0)) die('--cloud-credit must be a number >= 0 (USD left)');
    if (expires && !Number.isFinite(Date.parse(expires))) die('--expires must be an ISO time');
    edit((queue) => {
      const previous = queue.capacity?.cloudCredit ?? {};
      queue.capacity = {
        ...(queue.capacity ?? {}),
        cloudCredit: {
          left_usd: left,
          total_usd: total ?? previous.total_usd ?? null,
          expires: expires ? new Date(expires).toISOString() : (previous.expires ?? null),
          set: new Date().toISOString(),
        },
      };
    });
  }
  // QUOTA-REAL-1: the status line's reading is the percent and the reset when there is one; the estimate only without.
  // With the archived tasks: the cost model and the track hours read done work, which moves to queue-archive.json.
  const p = CH.forecast({ queue: require('./lib/queueArchive.js').withArchive(read(), FOLDER), events, now, observed: CH.readObserved(FOLDER) });
  if (a.includes('--json')) console.log(JSON.stringify(p, null, 2));
  else {
    console.log(CH.lines(p).join('\n'));
    // Last, since Antigravity's own command takes some seconds. Always at the real time: a reading is about now.
    return printClientQuota();
  }
}

/** CLIENT-QUOTA-1: one line per client on this machine (lib/clientQuota.js). It only adds lines, so it never fails the command. */
async function printClientQuota() {
  try {
    const lines = await require('./lib/clientQuota.js').quotaLines({ folder: FOLDER });
    console.log(['', 'Quota per client on this machine:', ...lines.map((l) => `  ${l}`)].join('\n'));
  } catch (e) {
    console.log(`The quota per client could not be read (${e?.code ?? e?.name ?? 'error'}).`);
  }
}

/** `ravenseat cost` (the usage is at the top of queue.mjs). */
export function cmdCost() {
  // ---- Cost per task. `cost measure <id...>` measures and saves again (e.g. older finished ones). ----
  // `cost --reads`: only the whole-file reads view (lib/wholeReads.js), not the full cost report.
  if (a.includes('--reads')) return cmdCostReads();
  // `cost --context`: only the context-carry view of one session transcript (lib/costContext.js, COST-CTX-1).
  if (a.includes('--context')) return cmdCostContext();
  // `cost --polls`: only the view of agents that keep checking a running test's output (lib/pollGuard.js).
  if (a.includes('--polls')) return cmdCostPolls();
  // `cost --by-model` (or `--split <row field>`, e.g. effort): only the by-model view (MODEL-AB-1).
  if (a.includes('--by-model') || a.includes('--split')) return cmdCostByModel();
  if (a[1] === 'measure') {
    const ids = positional(2, ['--findings', '--result']);
    if (!ids.length) die('cost measure <id> [...]');
    for (const id of ids) {
      const o = read().tasks.find((x) => x.id === id);
      if (!o) die(`Unknown task ${id}`);
      const m = measureTask(o);
      const r = edit((queue) => {
        const x = queue.tasks.find((y) => y.id === id);
        saveMeasurement(x, m);
        return x;
      });
      console.log(measurementLine(r));
    }
  } else {
    // With the archived tasks (lib/queueArchive.js, read-only): the all-time and window figures never change when a task
    // moves to the archive.
    const fullQueue = require('./lib/queueArchive.js').withArchive(read(), FOLDER);
    const since = sinceTime(val('--since'));
    // COST-SAME-1: every saved task cost at today's prices (lib/costEstimate.js repricedQueue), as the usage events are.
    const rows = readTimeLog();
    const events = TK.usageEvents(rows);
    const s = L.costStatistics(CE.repricedQueue(fullQueue, events), { since });
    if (s.cloudNotMeasured && !a.includes('--json')) console.log(`Not measured: ${s.cloudNotMeasured} task(s) ran in the cloud. Their use is not on this machine, so they are left out of the figures below.\n`);
    // CLW-4: the tasks run in a client that reports no token use are left out of every figure below (lib/costMeasures.js
    // measuredQueue): their cost is unknown, and as $0 or as a merged change without cost they would pull the
    // medians and the USD per merged change down. Said once here, and listed by id under the per-task lines.
    // The headline: USD per merged change (lib/costEstimate.js), all measured cost in the window / merged tasks. The
    // window is --since, otherwise the last WINDOW_DAYS days (the per-class lines below keep their all-time default).
    const from = since ? Date.parse(since) : Date.now() - CE.WINDOW_DAYS * 86_400_000;
    // ST-DATA-1: joined with the archived changelog of the window (a copy, never written), so the owner interventions
    // and reopens are the board's (queue-board/data/statistics.mjs reads the same).
    const { queue: measured, notMeasured } = CM.measuredQueue(require('./lib/changelogArchive.js').statisticsQueue(FOLDER, fullQueue, { from }).queue);
    const queue = CE.repricedQueue(measured, events);
    const unmeasuredLine = CM.notMeasuredLine(notMeasured, { since });
    if (unmeasuredLine && !a.includes('--json')) console.log(`${unmeasuredLine}\n`);
    const to = Date.now() + 1;
    const weeksFrom = Date.now() - 14 * 86_400_000;
    // A main session that worked in another repo is left out of the orchestration figures below (rowsHere), by the same
    // filter as the board (lib/statisticsSections.js sessionRowsHere, COST-SAME-1).
    const { rows: rowsHere, here, ...sessionsElsewhere } = SX.sessionRowsHere({
      rows, from: Math.min(from, weeksFrom), to, reader: TR, folder: TRANSCRIPTS, roots: () => SX.projectRoots(MAIN_TREE, git), neutral: SX.neutralFolders(),
    });
    // Turns and tools (lib/turnTools.js), read from the transcripts of the same window; it lists the same sessions.
    const turnsTools = turnsAndToolsFor({ rows, from, to });
    turnsTools.otherRepo = otherRepoList({ listed: turnsTools.otherRepo, other: sessionsElsewhere.other, here, rows, from, to });
    // The orchestration overhead (the main sessions' own cost, own_usd, else the status line minus their subagents) and the flow
    // figures over the SAME window, shown apart from the headline (lib/eventStatistics.js).
    // The session ids of the window and of the last two weeks (week over week below), so the transcripts folder is
    // listed once for both.
    const sessionIds = [
      ...new Set(ES.sessionCosts(rowsHere, { from: Math.min(from, weeksFrom), to }).map((x) => x.session_id)),
    ];
    const bySession = agentsBySession(sessionIds);
    // The plan register gives the findings' causes (post-merge defects); an unreadable one only leaves them out.
    let plans = null;
    try {
      plans = readPlans();
    } catch {
      plans = null; // error-ignored: the findings are one input of the right-first-time figure
    }
    const revertedCommits = ES.revertedCommitsIn(git(['log', BASE, '--grep=This reverts commit', '--format=%B']));
    // The headline (USD per merged change), the orchestration overhead, where the cost went and the flow figures over
    // the same window: one lib function (lib/statisticsSections.js costFigures), so the board's Efficiency block and
    // this report never disagree.
    const figures = SX.costFigures({
      queue,
      rows,
      sessionRows: rowsHere,
      baseGateOn: require('./lib/baseHealth.js').baseGateSetup(CONFIG).enabled,
      events,
      from,
      to,
      plans,
      reviewerTypes: L.REVIEWER_TYPES,
      revertedCommits,
      agentsBySession: bySession,
    });
    const { merged, orchestration, breakdown: where, flow } = figures;
    const efficiency = SX.efficiencyBlock({ queue, events, from, to, figures });
    // COST-ORCH-1: the orchestrator's own cost by kind (its session rows' usage columns), per merged task and per
    // active hour, with its pulse turns and the 30 % warning; and the cost per agent type with the output split.
    const orchestratorSplit = CM.orchestratorSplit({ rows: rowsHere, events, from, to, merged: merged?.merged ?? 0 });
    const agentTypes = CM.agentTypeCost(events, { from, to, orchestrator: orchestratorSplit });
    // Week over week: spend by usage time, tasks by start date, with n.
    const weeks = CM.weekOverWeek({
      queue,
      events,
      orchestratorUsd: (wFrom, wTo) =>
        ES.orchestrationOverhead({ rows: rowsHere, events, from: wFrom, to: wTo, agentsBySession: bySession }).usd,
    });
    // Per turn: the last 24 h against the 14 days before, per agent type (the 2x warning; measurement only).
    const turns = CM.turnCheck(rows);
    // Expected against measured effect per cost measure (lib/costMeasures.js COST_MEASURES): display only.
    const measures = CM.measureEffects({ queue, rows, settingOn: (key) => CM.settingIsOn(configValue(key)) });
    // Cost per task with all its runs (first track, fix rounds, continuations, reviewers, fix tasks), by cost. All
    // time unless --since, like the per-class lines.
    const perTask = CE.taskTotals({ queue, events, since: since ? Date.parse(since) : null });
    const max = Number(val('--max') ?? 10);
    const metrics = transcriptMetricsSince(from);
    const waste = wasteFor({ rows: rowsHere, from, to });
    const rework = CM.taskEfficiency({ queue, events });
    if (a.includes('--json')) {
      console.log(
        JSON.stringify(
          {
            perMerged: merged,
            orchestration,
            orchestratorSplit,
            agentTypes,
            breakdown: where,
            weeks,
            turns,
            measures,
            turnsAndTools: turnsTools,
            sessionsElsewhere,
            flow,
            efficiency,
            perTask,
            perClass: s.perClass,
            total: s.total,
            notMeasured: s.notMeasured,
            by: s.by,
            metrics,
            waste,
            rework,
          },
          null,
          2,
        ),
      );
      process.exit(0);
    }
    const label = since ? `since ${since.slice(0, 10)}` : `last ${CE.WINDOW_DAYS} days`;
    for (const l of CE.perMergedLines(merged, label)) console.log(l);
    for (const l of ES.overheadLines(orchestration, label)) console.log(cut(l, WIDTH));
    if (sessionsElsewhere.unknown.length)
      console.log(cut(`  ${sessionsElsewhere.unknown.length} main session(s) counted without knowing their repo (no readable transcript): ${sessionsElsewhere.unknown.map((x) => String(x).slice(0, 8)).join(', ')}`, WIDTH));
    for (const l of CM.orchestratorSplitLines(orchestratorSplit, label)) console.log(cut(l, WIDTH));
    for (const l of CM.breakdownLines(where, label)) console.log(cut(l, WIDTH));
    for (const l of CM.agentTypeLines(agentTypes, label)) console.log(cut(l, WIDTH));
    for (const l of CM.weekLines(weeks)) console.log(cut(l, WIDTH));
    for (const l of CM.turnCheckLines(turns)) console.log(cut(l, WIDTH));
    for (const l of CM.effectLines(measures)) console.log(cut(l, WIDTH));
    for (const l of TT.turnsToolsLines(turnsTools, label)) console.log(cut(l, WIDTH));
    for (const l of TW.partialReadLines(turnsTools.partial, TURN_MAX_FILE)) console.log(l);
    for (const l of CM.skippedForSizeLines(turnsTools.oversized, TURN_MAX_FILE)) console.log(l);
    for (const l of ES.flowLines(flow, label)) console.log(cut(l, WIDTH));
    for (const l of SX.efficiencyLines(efficiency, label)) console.log(cut(l, WIDTH));
    for (const l of CM.wasteLines(waste, label)) console.log(cut(l, WIDTH));
    for (const l of CM.taskEfficiencyLines(rework, label)) console.log(cut(l, WIDTH));
    for (const l of TM().metricsLines(metrics)) console.log(cut(l, WIDTH));
    for (const l of CE.taskTotalLines(perTask, max)) console.log(cut(l, WIDTH));
    if (!s.rows.length)
      console.log('No finished tasks with a measured cost yet (measured at set <id> done).');
    else {
      console.log(`Cost per task (${s.total.n} finished, $${s.total.usd} total; by start date):`);
      for (const k of s.perClass)
        console.log(
          `  ${k.class.padEnd(2)} n=${String(k.n).padEnd(3)} median $${k.median_usd}  sum $${k.usd}` +
            (k.reviewed ? `  findings H=${k.H} M=${k.M} L=${k.L} (${k.reviewed} reviewed)` : '') +
            // The split (lib/costMeasures.js costPhases) for the tasks measured since it exists.
            (k.phased ? `  build $${k.build_usd} review $${k.review_usd} fix $${k.fix_usd} (${k.phased} split)` : ''),
        );
      // What the helper agents added (lib/queueHelpers.js): the same numbers as `ravenseat helpers`.
      const helpers = HELP.helperRows(CONFIG, read());
      if (helpers.length) {
        const st = HELP.helperStatistics(read(), helpers.map((h) => h.name), { since: sinceTime(val('--since')) });
        console.log('Helper agents:');
        for (const h of helpers)
          console.log(cut(`  ${h.name.padEnd(20)} ${HELP.measurementText(st[h.name])}`, WIDTH));
      }
      console.log(`Last ${Math.min(max, s.rows.length)} finished (each task's own measurement):`);
      for (const x of s.rows.slice(0, max))
        console.log(
          `  ${x.id.padEnd(12)} ${String(x.class).padEnd(2)} $${String(x.usd).padEnd(7)} ${x.agents} agent(s)` +
            (x.findings ? `  H=${x.findings.H} M=${x.findings.M} L=${x.findings.L}` : '') +
            (x.result ? `  ${x.result}` : ''),
        );
    }
    // CLW-4: the finished tasks without a measured cost, by id, so they are seen and never read as $0.
    if (s.notMeasured.length) {
      console.log(`Not measured (${s.notMeasured.length}; no measured cost, any token use the client gave is shown):`);
      for (const x of s.notMeasured.slice(0, max))
        console.log(`  ${x.id.padEnd(12)} ${String(x.class).padEnd(2)} ${CM.notMeasuredText(x.client, x.usage)}`);
    }
  }
}

/**
 * `ravenseat cost --by-model [--split <row field>] [--since ...] [--json]` (MODEL-AB-1, lib/costMeasures.js splitBy):
 * per model and class the tasks, USD per merged task, fix rounds per task by cause and findings H/M per task; then the
 * fix rounds and the reviewers by their own model. The model (or the `--split` field, e.g. effort) is read from each
 * agent's own time log rows, never from the config. All time unless --since (by start date). Display only.
 */
function cmdCostByModel() {
  const key = a.includes('--split') ? val('--split') : 'model';
  if (!key || key.startsWith('--') || !/^[A-Za-z_][\w.]*$/.test(key)) die('--split <row field>, e.g. --split effort');
  // CLW-4: without the tasks run in a client that reports no token use (lib/costMeasures.js measuredQueue).
  const { queue: measured, notMeasured } = CM.measuredQueue(require('./lib/queueArchive.js').withArchive(read(), FOLDER));
  const rows = readTimeLog();
  const queue = CE.repricedQueue(measured, TK.usageEvents(rows));
  const since = sinceTime(val('--since'));
  // The post-merge defects per merged task, as the right-first-time figure counts them (lib/eventStatistics.js).
  let plans = null;
  try {
    plans = readPlans();
  } catch {
    plans = null; // error-ignored: the findings are one input of the defect count
  }
  // git() gives null on an error: then no reverts are counted.
  const reverted = ES.revertedCommitsIn(git(['log', BASE, '--grep=This reverts commit', '--format=%B']));
  const merged = queue.tasks.filter((o) => o?.status === 'done' && o.cost);
  const rft = ES.rightFirstTime(merged, queue, plans, (o) => !!o.merge_commit && reverted.has(o.merge_commit));
  const defects = new Map(rft.misses.map((m) => [m.id, m.defects.length]));
  const split = CM.splitBy({
    queue,
    rows,
    key,
    isReviewer: (t) => L.REVIEWER_TYPES.includes(t),
    from: since ? Date.parse(since) : null,
    defectsOf: (o) => defects.get(o.id) ?? 0,
  });
  if (a.includes('--json')) {
    console.log(JSON.stringify(split, null, 2));
    return;
  }
  const label = since ? `since ${since.slice(0, 10)}` : 'all time';
  const unmeasuredLine = CM.notMeasuredLine(notMeasured, { since });
  if (unmeasuredLine) console.log(cut(unmeasuredLine, WIDTH));
  for (const l of CM.splitLines(split, label)) console.log(cut(l, WIDTH));
}

/** A dotted key's value in queue.config.json (defaults included), e.g. `fixRound.continueWithinMin`. */
const configValue = (key) => String(key).split('.').reduce((x, k) => (x == null ? undefined : x[k]), CONFIG);

// ---- Transcript metrics (lib/transcriptMetrics.js): per model, tools and errors, API errors, active time ----
const TM = () => require('./lib/transcriptMetrics.js');
/** The metrics summary for the done rows in the time log since `from` (epoch ms), the same window as the headline. */
function transcriptMetricsSince(from) {
  return TM().metricsSummary(readTimeLog(), { from, to: Date.now() + 1 });
}

// ---- Turns and tools (lib/turnTools.js): the transcripts of the window, read once each ----
/**
 * A byte limit from the environment (a whole number above 0), else the default. Test seam only (KS-S39 r2:
 * costBigFile.test.ts runs the command with small limits); not a setting.
 */
const envBytes = (name, dflt) => {
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n > 0 ? n : dflt;
};
/**
 * The bytes read at most per `ravenseat cost` (newest transcripts first); the rest is counted as skipped. Measured
 * 2026-11-13: about 1 GB of transcripts took several minutes on a loaded machine, so the budget keeps the command short.
 */
const TURN_READ_BUDGET = envBytes('RAVENSEAT_COST_READ_BUDGET', 256 * 1024 ** 2);
/**
 * One transcript larger than this is read in part (COST-BIGFILE-1): from the first row of the window on, at most this
 * many bytes and never past the read budget (lib/transcriptWindow.js). It was skipped before, as hook-time.mjs still does.
 */
const TURN_MAX_FILE = envBytes('RAVENSEAT_COST_MAX_FILE', 300 * 1024 * 1024);

/** COST-BIGFILE-1: the window reads of a large transcript (readEach, wasteFiles, ...; unit tested in transcriptWindow.test.ts). */
const TW = require('./lib/transcriptWindow.js');

/** The context threshold (cost.contextThresholdK, a positive number; anything else = the default). */
function contextThresholdK() {
  const k = Number(CONFIG?.cost?.contextThresholdK);
  return Number.isFinite(k) && k > 0 ? k : TT.DEFAULT_THRESHOLD_K;
}

/**
 * The "worked in another repo" list of the report, in step with the cost filter (SX.sessionRowsHere): a session the
 * filter counts here is not listed, and one it left out that the turns reader did not reach (its read budget) is added.
 */
function otherRepoList({ listed, other, here, rows, from, to }) {
  const known = new Set(listed.map((o) => o.session));
  const costs = new Map(ES.sessionCosts(rows, { from, to }).map((x) => [x.session_id, x.usd]));
  const added = other
    .filter((o) => !known.has(o.session) && costs.has(o.session))
    .map((o) => ({ ...o, group: 'main session', usd: costs.get(o.session), usd_source: 'status line', turns: null }));
  return [...listed.filter((o) => !here.includes(o.session)), ...added].sort((x, y) => y.usd - x.usd);
}

/**
 * The transcripts changed since `from` (epoch ms): the main sessions and their subagents from the adapter's listing
 * (no folder, none), each with its size and mtime, newest first, so a read budget keeps the newest. Read-only; a file
 * that vanished between the listing and the stat is left out.
 */
function windowTranscripts(from) {
  const files = [];
  for (const { file, ...x } of TR.listTranscripts(TRANSCRIPTS)) {
    try {
      const st = fs.statSync(file);
      if (st.mtimeMs >= from) files.push({ file, size: st.size, mtime: st.mtimeMs, ...x });
    } catch {
      // error-ignored: a file that vanished is left out
    }
  }
  return files.sort((x, y) => y.mtime - x.mtime);
}

/**
 * The "Turns and tools" report over [from, to): the main session transcripts (<TRANSCRIPTS>/<session>.jsonl) and the
 * subagent transcripts (<TRANSCRIPTS>/<session>/subagents/agent-<id>.jsonl) changed since `from`, newest first within
 * TURN_READ_BUDGET, each streamed once (TR.readLines, never held whole) through timeCost.analyzeTranscript({ detail: true }). A
 * subagent's group is its type from the time log (or its .meta.json); a main session is "orchestrator" when its status
 * line rows say so, else "main session". Read-only; any read error leaves that file out.
 */
function turnsAndToolsFor({ rows, from, to }) {
  const files = windowTranscripts(from);
  const typeOf = new Map();
  const orchestrators = new Set();
  for (const r of rows ?? []) {
    if (r?.agent_id && r.agent_type) typeOf.set(r.agent_id, r.agent_type);
    if (r?.event === 'session' && r.orchestrator === true && r.session_id) orchestrators.add(r.session_id);
  }
  const metaType = (f) => {
    try {
      return JSON.parse(fs.readFileSync(f.file.replace(/\.jsonl$/, '.meta.json'), 'utf8')).agentType ?? null;
    } catch {
      return null; // error-ignored: no meta file
    }
  };
  const scan = { files: 0, bytes: 0, skipped: 0 };
  const bare = require('./lib/projectRoot.js').bareAgentType;
  const partial = [];
  // One transcript at a time (a generator), so only one is held in memory while the report adds it up.
  function* transcripts() {
    // COST-BIGFILE-1: a file over TURN_MAX_FILE is read from the window start on (TW.readEach), not skipped.
    // OPT-11: strict, so a read error part way is skipped as unreadable, never counted as the whole transcript.
    const analyze = (f, start) => TK.analyzeTranscript(TR.readLines(f.file, { strict: true, start }), { detail: true }).detail;
    for (const { f, out: detail } of TW.readEach(files, { from, maxFile: TURN_MAX_FILE, budget: TURN_READ_BUDGET, scan, partial, analyze })) {
      const group = f.main
        ? orchestrators.has(f.session) ? 'orchestrator' : 'main session'
        : (bare(typeOf.get(f.agent) ?? metaType(f)) ?? 'unknown');
      yield { group, session: f.session, main: f.main, detail };
    }
  }
  const sessionUsd = new Map(ES.sessionCosts(rows, { from, to }).map((x) => [x.session_id, x.usd]));
  const result = TT.turnsAndTools({
    transcripts: transcripts(),
    roots: SX.projectRoots(MAIN_TREE, git),
    neutral: SX.neutralFolders(),
    thresholdK: contextThresholdK(),
    from,
    to,
    sessionUsd,
    scan,
  });
  // COST-BIGFILE-1: a transcript over TURN_MAX_FILE read in part is named with its bytes (`partial`); one that could not
  // be read at all (no budget left, a read error) is still named as skipped for size, never dropped silently.
  return { ...result, partial, oversized: CM.skippedForSize(TW.unreadOversized(files, partial), TURN_MAX_FILE) };
}

/**
 * TOKEN-11: the Waste section's data, the orchestrator's main session transcripts of the window (the status line rows
 * name them), each streamed once under the same read budget as "Turns and tools". Counts only; a file over the cap or
 * budget, or unreadable, is counted in `skipped` (the logic and its test: CM.wasteFromTranscripts, costWaste.test.ts).
 */
function wasteFor({ rows, from, to }) {
  return CM.wasteFromTranscripts({
    rows,
    from,
    to,
    // COST-BIGFILE-1: a main transcript over TURN_MAX_FILE counts with the part it reads (from the window start on), so
    // the size and budget checks in CM see the bytes read; one that cannot be cut keeps its size and stays skipped.
    files: TW.wasteFiles(windowTranscripts(from), from, { maxFile: TURN_MAX_FILE, budget: TURN_READ_BUDGET }),
    readLines: (f) => TR.readLines(f.file, { strict: true, start: f.start ?? 0 }),
    maxFile: TURN_MAX_FILE,
    budget: TURN_READ_BUDGET,
  });
}

// ---- Context carry (lib/costContext.js): `ravenseat cost --context` ----
/**
 * The transcript for `cost --context`: `--session <path or id>` (a path that exists, else <TRANSCRIPTS>/<id>.jsonl), else
 * the newest main session changed since `from` that the status line rows name as the orchestrator, else the newest
 * main session. null when none is found.
 */
function contextTranscript(session, from) {
  if (session) {
    if (fs.existsSync(session)) return session;
    const f = path.join(TRANSCRIPTS, `${String(session).replace(/\.jsonl$/, '')}.jsonl`);
    return fs.existsSync(f) ? f : null;
  }
  const orchestrators = new Set();
  for (const r of readTimeLog({ from })) if (r?.event === 'session' && r.orchestrator === true && r.session_id) orchestrators.add(r.session_id);
  const mains = windowTranscripts(from).filter((f) => f.main);
  return (mains.find((f) => orchestrators.has(f.session)) ?? mains[0])?.file ?? null;
}

/**
 * `ravenseat cost --context [--session <jsonl or id>] [--since 24h] [--json]` (COST-CTX-1): per compaction period the
 * model calls and input sizes, the top 8 tool result sources by carry (estimated tokens x later calls in the period),
 * the avoidable repeats and the cost per call by context size, from one session transcript streamed once. `--since`
 * also picks the newest session in that window (default 24h) and, when given, skips the rows before it. Display only.
 */
function cmdCostContext() {
  if (a.includes('--session') && !/^[^-]/.test(val('--session') ?? '')) die('--session needs a path or a session id: ravenseat cost --context --session <jsonl or id>');
  const given = val('--since');
  const since = Date.parse(sinceTime(given ?? '24h'));
  const file = contextTranscript(val('--session'), since);
  if (!file) die(`No session transcript found${a.includes('--session') ? ` for ${val('--session')}` : ` in ${TRANSCRIPTS} since ${new Date(since).toISOString()}`}; pass --session <jsonl or id>.`);
  const CX = require('./lib/costContext.js');
  let r;
  try {
    r = CX.analyzeContext(TR.readLines(file, { strict: true }), { since: given ? since : null });
  } catch (e) {
    die(`Cannot read the transcript ${file}: ${e.code ?? e.message}`);
  }
  if (a.includes('--json')) {
    console.log(JSON.stringify({ transcript: file, since: given ? new Date(since).toISOString() : null, ...r }, null, 2));
    return;
  }
  const label = `${path.basename(file, '.jsonl').slice(0, 8)}${given ? `, since ${given}` : ''}`;
  // Not cut to the terminal width: the lines are short already, and a cut would hide the avoidable counts.
  for (const l of CX.contextLines(r, { label })) console.log(l);
}

// ---- Polling of running tests (lib/pollGuard.js): `ravenseat cost --polls` ----
/**
 * `ravenseat cost --polls [--since 7d] [--json]` (TOKEN-POLL-MEASURE): the episodes where an agent kept checking a
 * running test's output. The subagent transcripts of the window (windowTranscripts, newest first), each streamed once
 * under TURN_MAX_FILE and TURN_READ_BUDGET, every agent type (a missing or new type is "unknown", never left out);
 * then the main sessions with the budget that is left, only for the orchestrator's own pulse-check/status/state line.
 * A transcript's track is the `track` of its agent's start row in the time log, else the track its mission names.
 * Display only: it writes nothing.
 */
function cmdCostPolls() {
  const PG = require('./lib/pollGuard.js');
  const since = sinceTime(val('--since'));
  const from = since ? Date.parse(since) : Date.now() - CE.WINDOW_DAYS * 86_400_000;
  const typeOf = new Map();
  const trackOf = new Map();
  for (const r of readTimeLog({ from: from - 86_400_000 })) {
    if (r?.agent_id && r.agent_type) typeOf.set(r.agent_id, r.agent_type);
    if (r?.event === 'start' && r.agent_id && r.track) trackOf.set(r.agent_id, String(r.track));
  }
  const bare = require('./lib/projectRoot.js').bareAgentType;
  const metaType = (f) => {
    try {
      return JSON.parse(fs.readFileSync(f.file.replace(/\.jsonl$/, '.meta.json'), 'utf8')).agentType ?? null;
    } catch {
      return null; // error-ignored: no meta file
    }
  };
  const files = windowTranscripts(from);
  const scan = { files: 0, bytes: 0, skipped: 0 };
  const mainScan = { files: 0, bytes: 0, skipped: 0 };
  const parts = [];
  // Subagents first, so the read budget goes to agent polling; one transcript at a time.
  for (const main of [false, true]) {
    // COST-BIGFILE-1: a file over TURN_MAX_FILE is read from the window start on (TW.readEach), not skipped; both scans
    // share one budget (used).
    const analyze = (f, start) =>
      PG.analyzePolls(TR.readLines(f.file, { strict: true, start }), {
        session: f.session,
        agent: f.agent ?? null,
        main,
        since: from,
        type: main ? 'orchestrator' : (bare(typeOf.get(f.agent) ?? metaType(f)) ?? 'unknown'),
        track: main ? null : (trackOf.get(f.agent) ?? null),
      });
    const mine = files.filter((f) => Boolean(f.main) === main);
    const used = () => scan.bytes + mainScan.bytes;
    for (const { out } of TW.readEach(mine, { from, maxFile: TURN_MAX_FILE, budget: TURN_READ_BUDGET, scan: main ? mainScan : scan, used, analyze }))
      parts.push(out);
  }
  const rep = PG.sumPolls(parts, { scan, mainScan });
  if (a.includes('--json')) {
    console.log(JSON.stringify({ since: new Date(from).toISOString(), ...rep }, null, 2));
    return;
  }
  const label = since ? `since ${since.slice(0, 10)}` : `last ${CE.WINDOW_DAYS} days`;
  for (const l of PG.pollLines(rep, { label })) console.log(l);
}

// ---- Whole-file reads (lib/wholeReads.js): `ravenseat cost --reads` ----
/** Lines are counted only in files up to this size; a larger one shows its KB alone. */
const LINE_COUNT_MAX = 16 * 1024 * 1024;

/**
 * `ravenseat cost --reads [--since ...] [--limit N] [--json]`: the files tracks most often read whole, across tracks.
 * The data is the subagent transcripts of the cost window (the same listing and read budget as "Turns and tools"); a
 * main session is no track and is left out. A transcript's track is the `track` of its agent's start row in the time
 * log, else the track its mission names (timeCost), else the agent itself. Display only: it writes nothing.
 */
function cmdCostReads() {
  const WR = require('./lib/wholeReads.js');
  const raw = val('--limit');
  const limit = a.includes('--limit') ? Number(raw) : WR.DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) die('--limit must be a whole number 1-1000');
  const since = sinceTime(val('--since'));
  const from = since ? Date.parse(since) : Date.now() - CE.WINDOW_DAYS * 86_400_000;
  const to = Date.now() + 1;
  // agent id -> track label, from the time log's start rows.
  const trackOf = new Map();
  for (const r of readTimeLog()) if (r?.event === 'start' && r.agent_id && r.track) trackOf.set(r.agent_id, String(r.track));
  const scan = { files: 0, bytes: 0, skipped: 0 };
  // One transcript at a time (a generator), as in turnsAndToolsFor, so only one is held in memory.
  function* transcripts() {
    for (const f of windowTranscripts(from)) {
      if (f.main) continue;
      if (f.size > TURN_MAX_FILE || scan.bytes + f.size > TURN_READ_BUDGET) {
        scan.skipped++;
        continue;
      }
      let r;
      try {
        r = TK.analyzeTranscript(TR.readLines(f.file, { strict: true }), { detail: true }); // OPT-11: a partial read is skipped
      } catch {
        scan.skipped++;
        continue; // error-ignored: an unreadable transcript is counted as skipped
      }
      scan.files++;
      scan.bytes += f.size;
      // No track known: the agent counts as its own track (a label only, never a path).
      yield { track: trackOf.get(f.agent) ?? r.track ?? `agent:${f.agent}`, detail: r.detail };
    }
  }
  // A repo-relative path is a file of the main tree now; the join never leaves the main tree.
  const inMain = (rel) => {
    const p = path.resolve(MAIN_TREE, rel);
    const rootSlash = path.resolve(MAIN_TREE) + path.sep;
    return p.startsWith(rootSlash) ? p : null;
  };
  const exists = (rel) => {
    const p = inMain(rel);
    try {
      return Boolean(p && fs.statSync(p).isFile());
    } catch {
      return false; // error-ignored: not there now
    }
  };
  const sizeOf = (rel) => {
    const p = inMain(rel);
    try {
      const bytes = fs.statSync(p).size;
      if (bytes > LINE_COUNT_MAX) return { lines: null, bytes };
      const buf = fs.readFileSync(p);
      let lines = 0;
      for (const b of buf) if (b === 10) lines++;
      if (buf.length && buf[buf.length - 1] !== 10) lines++;
      return { lines, bytes };
    } catch {
      return null; // error-ignored: the size is only an approximation
    }
  };
  const rep = WR.wholeReads({
    transcripts: transcripts(),
    roots: SX.projectRoots(MAIN_TREE, git),
    exists,
    sizeOf,
    from,
    to,
    limit,
    caseInsensitive: process.platform === 'win32',
    scan,
  });
  if (a.includes('--json')) {
    console.log(JSON.stringify(rep, null, 2));
    return;
  }
  const label = since ? `since ${since.slice(0, 10)}` : `last ${CE.WINDOW_DAYS} days`;
  for (const l of WR.wholeReadLines(rep, label)) console.log(cut(l, WIDTH));
}

/**
 * `ravenseat stats comms [--days n] [--transcript <path>] [--json]` (EM-1, lib/commsStats.js): how the orchestrator
 * writes to the owner, per day, from one session transcript and the decision rows in the time log. Read-only and on
 * demand (0 tokens unless run), so it has no setting. Default: the project's newest transcript, found as the format
 * canary finds it (lib/clientCanary.js readLatest); when that is a subagent's file, its main session's file.
 * `ravenseat stats prompts` (PERM-1, lib/eventStatistics.js promptStatistics): the main session's permission prompts of
 * the last 7 days, per hour of main-session work, per tool and first command word.
 */
export function cmdStats() {
  if (a[1] === 'prompts') {
    const now = Date.now();
    const s = ES.promptStatistics(readTimeLog({ from: now - 8 * 86_400_000 }), { from: now - 7 * 86_400_000, to: now + 1 });
    for (const l of ES.promptLines(s, 'last 7 days')) console.log(l);
    return;
  }
  if (a[1] === 'rounds') {
    const RC = require('./lib/roundCause.js');
    const FR = require('./lib/fixRound.js');
    const tasks = require('./lib/queueArchive.js').withArchive(read(), FOLDER).tasks;
    const s = RC.causeSummary(tasks);
    // FIXCAUSE-1: fix rounds per root cause, over --days n when given (otherwise all time). The --json shape is unchanged.
    const rdays = a.includes('--days') ? Number(val('--days')) : null;
    if (rdays != null && (!Number.isInteger(rdays) || rdays < 1 || rdays > 365)) die('--days must be a whole number 1-365');
    const root = FR.rootCauseSummary(tasks, { from: rdays != null ? Date.now() - rdays * 86_400_000 : null });
    if (a.includes('--json')) console.log(JSON.stringify(s, null, 2));
    else for (const l of [...RC.causeLines(s), ...FR.rootCauseLines(root, rdays != null ? `last ${rdays} days` : 'all time')]) console.log(l);
    return;
  }
  if (a[1] !== 'comms') die('Use: ravenseat stats comms [--days n] [--transcript <path>] [--json] | ravenseat stats prompts');
  const days = a.includes('--days') ? Number(val('--days')) : 7;
  if (!Number.isInteger(days) || days < 1 || days > 365) die('--days must be a whole number 1-365');
  // A bare `--transcript` (or one followed by another flag) is a typo, not "use the newest": say so.
  if (a.includes('--transcript') && !/^[^-]/.test(val('--transcript') ?? ''))
    die('--transcript needs a path: ravenseat stats comms --transcript <path>');
  let file = a.includes('--transcript') ? val('--transcript') : TR.newestTranscript(TRANSCRIPTS);
  if (!a.includes('--transcript') && file) {
    const session = TR.sessionOfTranscript(file);
    if (session) file = path.join(TRANSCRIPTS, `${session}.jsonl`);
  }
  if (!file) die(`No transcript found in ${TRANSCRIPTS}; pass --transcript <path>.`);
  const CS = require('./lib/commsStats.js');
  const now = Date.now();
  const decisionRows = readTimeLog({ from: now - (days + 1) * 86_400_000 }).filter((r) => r?.event === 'decision');
  // Streamed line by line (lib/commsStats.js analyzeFile): a main session's transcript can be hundreds of MB.
  let r;
  try {
    r = CS.analyzeFile(file, { now, days, decisionRows });
  } catch (e) {
    die(`Cannot read the transcript ${file}: ${e.code ?? e.message}`);
  }
  if (a.includes('--json')) console.log(JSON.stringify({ transcript: file, days, ...r }, null, 2));
  else {
    for (const l of CS.report(r, { days })) console.log(l);
    console.log(`Transcript: ${file}`);
  }
}

/** `ravenseat calibrate` (the usage is at the top of queue.mjs). */
export function cmdCalibrate() {
  // ---- The calibration view (lib/costEstimate.js): how far the minute estimates and the cost model are off per class.
  // Read-only: it never changes the weights, the order or the queue. ----
  const days = a.includes('--days') ? Number(val('--days')) : CE.WINDOW_DAYS;
  if (!Number.isInteger(days) || days < 1 || days > 365) die('--days must be a whole number 1-365');
  const min = a.includes('--min') ? Number(val('--min')) : CE.MIN_SAMPLE;
  if (!Number.isInteger(min) || min < 1) die('--min must be a whole number >= 1');
  // CLW-4: an older $0 stored for a task whose client reports no token use is no cost sample (its times still count).
  const log = readTimeLog();
  const queue = CE.repricedQueue(CM.measuredQueue(read(), { drop: false }).queue, TK.usageEvents(log));
  const c = CE.calibration(queue, { windowDays: days, minSample: min, gaps: require('./lib/timeGaps.js').findGaps(log) });
  if (a.includes('--json')) console.log(JSON.stringify(c, null, 2));
  else {
    for (const l of CE.calibrationLines(c)) console.log(l);
    if (c.rows.some((r) => r.n_cost)) console.log("  Median USD is at today's prices; the ~$ estimates still learn from each task's cost at the price of its day.");
  }
}
