// =============================================================
// cli/view.mjs: the read-only views of the queue: show (short and full), state, info, activeOnes and diagnose.
//
// show without a flag is the short view (active, startable, counts); show --full/--all/--grouped/--project is the
// table. state is the one-line status with exit code 3 for an empty queue, info one task, diagnose the problems.
//
// Why a module: queue.mjs was one file of about 6,300 lines. It is now a thin entry point (the usage comment and the
// dispatch on the command word) plus the modules in cli/. The code was moved as it was: same output, exit codes and files.
//
// Used by: queue.mjs (dispatch).
// Tested in: lib/__tests__/queueNoAgent.test.ts, queueSilent.test.ts, queueAnswer.test.ts, queueFocus.test.ts, queueBoard.test.ts.
// =============================================================

import fs from 'node:fs';
import path from 'node:path';

import {
  a, branchFor, branchInfo, CE, CLI, commitsText, CONFIG, cut, D, die, FOLDER, FX, L, MAIN_TREE, positional, queueBranchId, read, readCursor, readPlans, require,
  saysFocusEnd, TIME_LOG, TK, uncommittedPaths, val, WIDTH,
} from './context.mjs';
import { activityFor, costEstimateState, dailyUsageFor, findSilent, findSpinning, findWithoutAgent, measureLoad, nextCostUsd, timeLogOnce } from './tracks.mjs';
import { batchGroupLine } from './batch.mjs';
import { countLines, followLines } from './orchestrator.mjs';
import { findingsLineNow, findingsStateNow } from './finding.mjs';
import { inboxLineNow } from './planInbox.mjs';
import { baseHealthLine } from './baseHealth.mjs';
import { triageState } from './triage.mjs';
import { installInfo, showUpdateLine } from './update.mjs';

// The checks before a task starts (PS-3): a D or D+ without its own size is marked where the size is shown.
// Each library is loaded on first use (SPD-6): a plain `show` or `state` never needs the history join. The paths stay
// static strings, so scripts/test-changed.mjs still follows them; require caches, so a second call costs a lookup.
const sc = () => require('./lib/startChecks.js');
// PULSE-HOLD-2: "[HELD] " before the title of a task the owner holds (pulse-check --hold), on every status.
const heldTag = (o) => (require('./lib/logic/base.js').holdOf(o) ? '[HELD] ' : '');
// `info <id> --history` (roadmap 0ø J5): the same join as the board's History in the detail panel.
const hist = () => require('./lib/taskHistory.js');
const ta = () => require('./lib/timeLogArchive.js');
const flog = () => require('./lib/findingLog.js');
// TOKEN-14: show's plain row filter (--filter <text>, --ids <a,b>); the flags are checked in queue.mjs before this runs.
const SA = () => require('./lib/showArgs.js');

/** The history of one task from the queue, the time log (with its archives) and the finding log. Read-only. */
function historyOf(o, queue) {
  const since = Date.parse(o.added_at ?? '');
  let rows = [];
  try {
    rows = TK.readRows(ta().readText(TIME_LOG, Number.isFinite(since) ? { from: since } : {}));
  } catch {
    rows = []; // no time log yet: the queue's own times still count
  }
  let findings = [];
  try {
    findings = flog().read(null, { since: Number.isFinite(since) ? since : null, includeArchive: true }).rows;
  } catch {
    findings = [];
  }
  return hist().taskHistory({ task: o, queue, rows, findings, now: Date.now() });
}

/** "picked by X 3 h ago · 2 commits · OLD" for a picked task. */
function pickLine(o) {
  const g = branchInfo(o.branch ?? branchFor(o.id));
  const age = o.picked_at ? L.ageText(Date.now() - Date.parse(o.picked_at)) : '?';
  const old = L.isOldPick(o, g)
    ? ' · OLD (over 72 h without commits; never released automatically)'
    : '';
  return `picked by ${o.picked_by ?? '?'} ${age} ago · ${commitsText(g.commits)} on ${o.branch ?? branchFor(o.id)}${old}`;
}

/** One line when setup was last run for an older version (the board has it as a banner). Never stops the view. */
function setupBehindLine() {
  try {
    const U = require('./lib/queueUpdate.js');
    const inst = installInfo();
    return U.setupBehindLine({
      mode: inst.mode,
      installed: inst.version,
      setupVersion: U.readSetupRecord(fs, path.join(FOLDER, 'setup.json')),
      // IN-21: edited copies older than the plugin need setup --update (read only when the line is shown).
      edited: () => (inst.pluginRoot ? require('./lib/projectFiles.js').editedCopies(inst.pluginRoot, MAIN_TREE, FOLDER, { olderOnly: true }) : []),
    });
  } catch {
    return null;
  }
}

/**
 * One line while the backup is off and the queue holds real work, at most once in 30 days (lib/optInChecks.js backupLine).
 * Never for an agent, a hook, CI or a track's worktree. Never stops the view.
 */
function backupOfferLine(queue) {
  try {
    if (require('./lib/queueUpdate.js').quietReason({ argv: a, env: process.env }) || require('./lib/backup.js').blockedHere()) return null;
    return require('./lib/optInChecks.js').backupLine({ folder: FOLDER, tasks: qa().withArchive(queue, FOLDER).tasks.length, plans: readPlans().entries.length, cli: CLI });
  } catch {
    return null; // error-ignored: a plans.json that cannot be read is another command's message
  }
}

/** show prints tables for people. Silently ignoring --json gave a script text it could not parse (test round 5, Q10). */
function refuseJson() {
  if (a.includes('--json')) die('show has no --json. Use ravenseat state for JSON, or ravenseat info <id> --json for one task.');
}

/** From a track's worktree: its time used against the estimate (lib/trackClock.js); elsewhere nothing. */
function sayTrackTime(queue) {
  const id = queueBranchId();
  const line = id && require('./lib/trackClock.js').timeLine(queue.tasks.find((o) => o.id === id));
  if (line) console.log(line);
}

/**
 * `ravenseat show` without --full/--all/--grouped/--project: the short view (the usage is at the top of queue.mjs).
 * `log`: the time log the stuck sweep of this show read (cli/pulse/act.mjs stuckPiggybackReport), or null.
 */
export function cmdShowSummary({ log: swept = null } = {}) {
  // The short view by default (active ones, startable and counts, under about 3,000 chars); the full table was
  // about 66,000 chars (about 20,000 tokens per call). `--summary` is also accepted. The full one: `show --full`.
  refuseJson();
  const queue = read();
  // The owner's drain (IN-18), first of all: one line, so nobody starts new tracks while it is on.
  const drain = L.drainLine(queue, CLI);
  if (drain) console.log(drain);
  sayTrackTime(queue);
  // The checks below and the budget share one read of the time log.
  const log = swept ?? timeLogOnce(queue);
  // First, so it survives when the after-compact hook trims the show output.
  const noAgentList = findWithoutAgent(queue, { rows: log.rows });
  const withoutAgent = L.withoutAgentLines(noAgentList);
  if (withoutAgent.length) console.log(`${withoutAgent.join('\n')}\n`);
  // Silent tracks (an agent worktree, but no sign of life), right after.
  const silentList = findSilent(queue, { rows: log.rows, withoutAgent: noAgentList });
  const silent = L.silentLines(silentList);
  if (silent.length) console.log(`${silent.join('\n')}\n`);
  // SPINNING (lib/trackSpin.js): busy, but no real work. Shown only; nothing is stopped.
  const spinning = require('./lib/trackSpin.js').spinLines(findSpinning(queue, { silent: silentList, rows: log.rows }), { cli: CLI });
  if (spinning.length) console.log(`${spinning.join('\n')}\n`);
  const onCancelled = L.waitingOnCancelledLines(L.waitingOnCancelled(queue));
  if (onCancelled.length) console.log(`${onCancelled.join('\n')}\n`);
  // The base branch's health (lib/baseHealth.js): one line, also first, since a red base stops every merge.
  const baseLine = baseHealthLine();
  if (baseLine) console.log(baseLine);
  const setupLine = setupBehindLine();
  if (setupLine) console.log(setupLine);
  // A newer ravenseat (cli/update.mjs): from the cache only, at most once a day per version, quiet for agents and CI.
  const updateLine = showUpdateLine();
  if (updateLine) console.log(updateLine);
  // The wiring spec's open items (lib/wiringItems.js): done waits for them, so they are said near the top too.
  const wiringLine = require('./lib/wiringItems.js').summaryLine(queue.tasks, CLI);
  if (wiringLine) console.log(wiringLine);
  for (const l of require('./lib/taskTypes.js').showLines({ cfg: CONFIG, queue }, CLI)) console.log(l);
  // The calibrated cost estimate (~$x) on the startable lines and the budget outlook (lib/costEstimate.js).
  const measuredQueue = qa().withArchive(queue, FOLDER);
  const costModel = CE.costModel(measuredQueue);
  for (const l of L.summaryView(queue, {
    minutesFor: require('./lib/queueSchedule.js').shownMinutes(measuredQueue),
    uncommitted: uncommittedPaths(),
    dailyUsage: dailyUsageFor(queue, { log }),
    width: WIDTH,
    cursor: readCursor(),
    load: measureLoad(),
    costEstimate: (o) => CE.calibratedCost(o, costModel),
    outlook: CE.budgetOutlook,
    // Its own record, apart from fill's focus line: merge cuts the output of the set and fill it runs.
    focusNotice: saysFocusEnd('focus-show', queue),
  }))
    console.log(l);
  // IN-10b #46: when nothing but the batch queue is left, the next step in one line (lib/logic/batch.js).
  const batchNext = require('./lib/logic/batch.js').batchOnlyLine(queue, { cli: CLI });
  if (batchNext) console.log(batchNext);
  // Loose waits (free text or an unregistered question, or an answer that still blocks).
  for (const l of L.resolveWaitsLines(L.resolveWaits(queue), { max: 5 })) console.log(l);
  // Follow-ups, new findings and unsorted captured plans in one line, only when a number changed (show --full has the
  // full lines). In the after-compact hook's show it is left to the pulse that follows.
  for (const l of countLines('counts-show')) console.log(l);
  const backup = backupOfferLine(queue);
  if (backup) console.log(backup);
}

/** `ravenseat show` (the usage is at the top of queue.mjs). `log` as in cmdShowSummary. */
export function cmdShow({ log: swept = null } = {}) {
  refuseJson();
  const queue = read();
  const drain = L.drainLine(queue, CLI); // IN-18: the owner's drain, one line first (as in the short view)
  if (drain) console.log(drain);
  sayTrackTime(queue);
  const all = a.includes('--all');
  const register = queue.projects ?? {};
  const pid = val('--project');
  const inProject = (o) => !pid || L.projectFor(o, register) === pid;
  // TOKEN-14 (lib/showArgs.js): --filter <text> / --ids <a,b> narrow every section (table, proposals, batch groups,
  // outside-queue rows). Zero hits print the count and the filter and stop: never the full table.
  const filt = SA().rowFilter(a.slice(1));
  const keep = (o) => !filt || filt.test(o);
  const tableBase = queue.tasks
    .filter((o) => o.status !== 'proposed' && !L.isExternalRow(o) && !L.inBatchQueue(o))
    .filter((o) => all || !['done', 'cancelled'].includes(o.status))
    .filter(inProject);
  const proposedBase = queue.tasks.filter((o) => o.status === 'proposed' && !L.inBatchQueue(o)).filter(inProject);
  const batchBase = L.batchGroups(queue).filter((g) => !pid || g.pid === pid);
  const registeredBase = queue.tasks.filter((o) => L.isExternalRow(o) && o.status === 'external');
  const externalRow = (o) => ({ id: o.id, title: `${o.title ?? ''} ${o.external_name ?? ''}` });
  if (filt) {
    const looked =
      tableBase.length + proposedBase.length + batchBase.reduce((s, g) => s + g.tasks.length, 0) + registeredBase.length;
    const hits =
      tableBase.filter(keep).length +
      proposedBase.filter(keep).length +
      batchBase.reduce((s, g) => s + g.tasks.filter(keep).length, 0) +
      registeredBase.filter((o) => keep(externalRow(o))).length;
    if (!hits) {
      console.log(SA().zeroLine(filt, looked));
      return;
    }
    console.log(`show ${filt.label}: ${hits} of ${looked} row(s) match.`);
  }
  const uncommitted = uncommittedPaths();
  // Shared ranking (focusStep, then score); parked and the blockers "outside focus"/"parked" from the same source.
  const rk = L.rankingContext(queue);
  // A pending task without other blockers that owns an uncommitted file is skipped by `next`; say why.
  // A ready task that does not start now gets the reason state() gives it: the load guard ("ready, waiting on the
  // load guard (...)", finding #40) or another start guard. Without this the row had no reason at all.
  const log = swept ?? timeLogOnce(queue); // one read of the time log for the budget and the track checks below
  const held = new Map(
    L.state(queue, dailyUsageFor(queue, { log }), { uncommitted, load: measureLoad(), cursor: readCursor() }).blocked.map((b) => [b.id, b.blockers]),
  );
  const blockersFor = (o) => {
    const h = L.blockersWithPause(o, queue, rk);
    const u = h.length ? null : L.uncommittedCollision(o, uncommitted);
    if (u) return [`file ${u.path} is uncommitted in the main tree`];
    return h.length ? h : (held.get(o.id) ?? []);
  };
  const withStep = rk.applies || queue.tasks.some((o) => L.parkedNow(o, rk.now));
  // The calibrated cost estimate (~$x) next to the minute estimate (lib/costEstimate.js); the order is unchanged.
  const measuredQueue = qa().withArchive(queue, FOLDER);
  const costModel = CE.costModel(measuredQueue);
  const costCol = (o) => CE.costText(CE.calibratedCost(o, costModel));
  const minutesFor = require('./lib/queueSchedule.js').shownMinutes(measuredQueue);
  const rowsAll = tableBase
    .filter(keep)
    .map((o) => {
      const r = o.status === 'waiting' ? L.ranking(o, queue, rk) : null;
      return { o, r, s: r ? r.score : null, h: o.status === 'waiting' ? blockersFor(o) : [] };
    })
    // As before: pending ones by priority at the top, then the rest (running, picked, review, done) in queue order. With focus
    // or parked, the pending ones are sorted by stage first (parked last among them).
    .sort(
      (x, y) =>
        (withStep ? (x.r?.stage ?? 3e6) - (y.r?.stage ?? 3e6) : 0) || (y.s ?? -1) - (x.s ?? -1),
    );
  // A filtered table is cut at FILTER_MAX rows and says so; the unfiltered one is the explicit full view.
  const rows = filt ? rowsAll.slice(0, SA().FILTER_MAX) : rowsAll;
  const under = (text, indent) => {
    console.log(`${' '.repeat(indent)}↳ ${cut(text, WIDTH - indent - 2)}`);
  };
  // First, so it survives when the after-compact hook trims the show output. A filtered show prints only its rows.
  if (!filt) {
    const noAgentList = findWithoutAgent(queue, { rows: log.rows });
    const withoutAgent = L.withoutAgentLines(noAgentList);
    if (withoutAgent.length) console.log(`${withoutAgent.join('\n')}\n`);
    const silentList = findSilent(queue, { rows: log.rows, withoutAgent: noAgentList });
    const silent = L.silentLines(silentList);
    if (silent.length) console.log(`${silent.join('\n')}\n`);
    // SPINNING (lib/trackSpin.js): busy, but no real work. Shown only; nothing is stopped.
    const spinning = require('./lib/trackSpin.js').spinLines(findSpinning(queue, { silent: silentList, rows: log.rows }), { cli: CLI });
    if (spinning.length) console.log(`${spinning.join('\n')}\n`);
    // PARK-RELEASE-1: one line when parked tasks released their file claims.
    const released = L.releasedLines(queue.tasks, { cli: CLI });
    if (released.length) console.log(`${released.join('\n')}\n`);
  }
  if (a.includes('--grouped')) {
    // Tree: project -> feature -> tasks, narrow enough for a narrow terminal window.
    for (const p of L.groups(
      rows.map((r) => r.o),
      register,
    )) {
      const header = `${p.pid}${p.title ? `  ${p.title}` : ''}${p.pause ? '  [PAUSE]' : ''}`;
      console.log(cut(header, WIDTH));
      for (const f of p.features) {
        console.log(`  ${cut(f.feature, WIDTH - 2)}`);
        for (const o of f.tasks) {
          const r = rows.find((x) => x.o === o);
          const col = `    ${o.id.padEnd(12)} ${o.status.padEnd(8)} ${String(o.class ?? '?').padEnd(2)} ${`${minutesFor(o)}m`.padEnd(5)} ${costCol(o).padEnd(6)} `;
          // A D or D+ without its own size (PS-3, lib/startChecks.js): the 30-minute estimate is a guess, so say it.
          console.log(col + cut(`${heldTag(o)}${sc().sizeNotSet(o) ? `[${sc().SIZE_NOT_SET}] ` : ''}${o.title}`, WIDTH - col.length));
          if (o.status === 'picked') under(pickLine(o), 6);
          else if (r.h.length) under(r.h.join(' · '), 6);
        }
      }
    }
  } else {
    for (const { o, s, h, r } of rows) {
      const col = [
        o.id.padEnd(12),
        o.status.padEnd(9),
        String(o.class ?? '?').padEnd(3),
        String(o.domain ?? '?').padEnd(14),
        `${minutesFor(o)} min`.padEnd(8),
        costCol(o).padEnd(6),
        s == null ? '        ' : String(s).padEnd(8),
        // The stage (T2 ..., rest) only when focus applies, so the table is otherwise as before.
        ...(rk.applies
          ? [(r ? (r.parked ? 'parked' : L.stepText(r).split(' ')[0]) : '').padEnd(7)]
          : []),
        `${heldTag(o)}${sc().sizeNotSet(o) ? `[${sc().SIZE_NOT_SET}] ` : ''}${o.title}`,
      ];
      console.log(col.join(' '));
      if (o.status === 'picked') console.log(`${' '.repeat(13)}↳ ${pickLine(o)}`);
      else if (h.length) console.log(`${' '.repeat(13)}↳ ${h.join(' · ')}`);
      if (r?.dragged_by) console.log(`${' '.repeat(13)}↳ dragged along by ${r.dragged_by} (in focus)`);
    }
  }
  const tableCut = SA().cutLine(rows.length, rowsAll.length);
  if (tableCut) console.log(tableCut);
  // Proposals separately: they do not start until they are approved.
  const proposedAll = proposedBase.filter(keep).sort((x, y) => Number(y.value ?? 5) - Number(x.value ?? 5));
  const proposed = filt ? proposedAll.slice(0, SA().FILTER_MAX) : proposedAll;
  if (proposed.length) {
    console.log(
      `\nSUGGESTION (${proposedAll.length}, not started until they are approved: ravenseat approve <id...>):`,
    );
    for (const o of proposed) {
      console.log(
        [
          o.id.padEnd(12),
          String(o.class ?? '?').padEnd(3),
          String(o.domain ?? '?').padEnd(14),
          `${minutesFor(o)} min`.padEnd(8),
          costCol(o).padEnd(6),
          `value ${o.value ?? 5}`.padEnd(9),
          `from ${o.added_by ?? '?'}`.padEnd(16),
          // No content_min (an imported issue): the estimate is the default, so say it (lib/queueProposals.js).
          `${o.content_min == null ? '[size not set] ' : ''}${o.title}`,
        ].join(' '),
      );
    }
    const proposedCut = SA().cutLine(proposed.length, proposedAll.length);
    if (proposedCut) console.log(proposedCut);
  }
  // The batch queue separately (not started alone; packed with queue.mjs batch pack). Filtered: the groups that hold a
  // matching task.
  const batchGr = batchBase.filter((g) => !filt || g.tasks.some(keep));
  if (batchGr.length) {
    const n = batchGr.reduce((s, g) => s + g.count, 0);
    const readyOnes = batchGr.filter((g) => g.ready).length;
    console.log(
      `\nBATCH_QUEUE (${n} task(s) in ${batchGr.length} group(s)${readyOnes ? `, ${readyOnes} ready for packing` : ''}; ` +
        'not started alone, see ravenseat batch):',
    );
    for (const g of batchGr) console.log(cut(`  ${batchGroupLine(g)}`, WIDTH));
    // IN-10b #46: when nothing but the batch queue is left, the next step in one line (lib/logic/batch.js).
    const next = filt ? null : require('./lib/logic/batch.js').batchOnlyLine(queue, { pid, cli: CLI });
    if (next) console.log(next);
  }
  // Work registered outside the queue (external add) separately; it owns files, but is not work in the queue.
  const registered = registeredBase.filter((o) => keep(externalRow(o)));
  if (registered.length) {
    const areas = registered.some(require('./lib/logic/conflicts.js').isArea) ? '; an area kept with pick --area: ravenseat release <id>' : '';
    console.log(
      `\nOUTSIDE QUEUE (${registered.length}, registered with external add; owns the files until ravenseat external done "<name>"${areas}):`,
    );
    for (const o of registered) {
      const age = o.added_at ? L.ageText(Date.now() - Date.parse(o.added_at)) : '?';
      const owner = [...(o.owned_files ?? []), ...(o.owner_db ?? [])].join(', ');
      console.log(
        cut(
          `${o.id.padEnd(24)} "${o.external_name}" ${age} ago · ${owner}${o.branch ? ` · branch ${o.branch}` : ''}`,
          WIDTH,
        ),
      );
    }
  }
  // A filtered show ends with its rows: the status, focus, budget and waits lines below are the unfiltered view's.
  if (filt) return;
  const usage = dailyUsageFor(queue, { log });
  const t = L.state(queue, usage, { uncommitted, cursor: readCursor(), load: measureLoad() });
  console.log(`\n${L.stateLine(t)}`);
  // The base branch's health (lib/baseHealth.js), one line under the status line.
  const baseLine = baseHealthLine();
  if (baseLine) console.log(baseLine);
  for (const l of require('./lib/taskTypes.js').showLines({ cfg: CONFIG, queue }, CLI)) console.log(l);
  if (t.focus)
    console.log(cut(`FOCUS${t.focus.name ? ` "${t.focus.name}"` : ''}: ${t.focus.text}`, WIDTH));
  if (t.focus?.notice) console.log(`NOTICE: ${t.focus.notice}`);
  const b = L.budgetGuard(queue, usage);
  if (b.active) console.log(b.message);
  // What would start now, estimated (calibrated) against what is left of the daily budget. Information only.
  if (b.active && !b.stop) console.log(CE.budgetOutlook(b, nextCostUsd(queue, uncommitted, costModel)).message);
  const n = L.nightGuard(queue);
  if (n.active) console.log(n.message);
  // Loose waits (free text or an unregistered question, or an answer that still blocks).
  for (const l of L.resolveWaitsLines(L.resolveWaits(queue), { max: 50 })) console.log(l);
  for (const l of [...followLines(), findingsLineNow(), inboxLineNow(), backupOfferLine(queue)]) if (l) console.log(l);
}

/** `ravenseat state` (the usage is at the top of queue.mjs). */
export function cmdState() {
  const queue = read();
  const log = timeLogOnce(queue); // one read of the time log for the budget and the track checks below
  const usage = dailyUsageFor(queue, { log });
  const uncommitted = uncommittedPaths();
  const t = L.state(queue, usage, {
    uncommitted,
    cursor: readCursor(),
    load: measureLoad(),
  });
  // The calibrated cost estimates (always included): the model per class, what can start now with ~$ each (empty when
  // a guard stops new starts), and the daily budget outlook (null without a budget).
  t.costEstimate = costEstimateState(queue, t.canStart ? uncommitted : null, usage);
  // A separate list of loose waits (always included; empty list when everything is in order).
  t.resolveWaits = L.resolveWaits(queue);
  // Running tracks without an agent (always included; empty list when all is well).
  t.withoutAgent = findWithoutAgent(queue, { rows: log.rows });
  // Silent tracks: an agent worktree, but no sign of life for limits.silentMin (always included; empty when all is well).
  t.silent = findSilent(queue, { rows: log.rows, withoutAgent: t.withoutAgent });
  // SPINNING tracks: busy without real work (lib/trackSpin.js; always included, empty when all is well).
  t.spinning = findSpinning(queue, { silent: t.silent, rows: log.rows });
  // The parallelism (active ones, max, share, threshold, low) always; the findings only when it is low.
  // With the load, so `parallel.loadLimit` says when the load guard is the limit (finding #34).
  const par = D.parallelDiagnose(queue, { load: measureLoad() });
  t.parallel = { ...par, findings: par.low ? par.findings : [] };
  // Open fix tasks and the task(s) they fix (`fixes`, lib/fixLinks.js; always included, empty when there are none).
  t.fixLinks = FX.openFixLinks(queue.tasks);
  // Findings the tracks reported outside their scope (ravenseat finding): how many are not triaged yet, and their ids.
  t.findings = findingsStateNow();
  // The wiring spec's open items across the queue (lib/wiringItems.js; always included, empty when none is open).
  t.wiring = require('./lib/wiringItems.js').openState(queue.tasks);
  console.log(JSON.stringify(t, null, 2));
  if (t.empty) process.exit(3);
}

/** `ravenseat diagnose` (the usage is at the top of queue.mjs). */
export function cmdDiagnose() {
  // ---- The whole queue diagnosis, regardless of parallelism (read-only) ----
  const d = D.parallelDiagnose(read(), { load: measureLoad() });
  if (a.includes('--json')) console.log(JSON.stringify(d, null, 2));
  else console.log(D.diagnoseFull(d).join('\n'));
}

const qa = () => require('./lib/queueArchive.js');
/** The line that says a task is archived and where (info, explain). */
const archivedLine = (o) =>
  `ARCHIVED (read-only): ${o.id} is ${o.status}, moved ${o.archived_at ?? '(time unknown)'} to ${qa().fileOf(FOLDER, o)} ` +
  '(history.archiveDoneAfterDays). A new task that depends on it brings it back.';

/** OUTPUT-REPEAT-1: `info --json` without --full keeps this many of the newest remarks. */
const INFO_REMARKS = 3;

/**
 * OUTPUT-REPEAT-1: the task as `info --json` prints it: without the closed review findings, the cost and the older
 * remarks, which were most of up to 27,000 characters and are seldom what the reader came for. `left_out` names every
 * field that was cut and the command that prints it all; a task with nothing to cut is printed as it is. Pure.
 * @param {object} o the task
 * @param {{ cli?: string }} [opts]
 */
export function infoJson(o, { cli = CLI } = {}) {
  const out = { ...o };
  const left = {};
  if (Array.isArray(o.review_items)) {
    // Only a finding that says it is closed goes; one with any other status, or none, stays.
    const kept = o.review_items.filter((x) => x?.status !== 'closed');
    if (kept.length < o.review_items.length) {
      out.review_items = kept;
      left.review_items = `${o.review_items.length - kept.length} closed of ${o.review_items.length}`;
    }
  }
  if (o.cost != null) {
    delete out.cost;
    left.cost = 'all of it';
  }
  if (Array.isArray(o.remarks) && o.remarks.length > INFO_REMARKS) {
    out.remarks = o.remarks.slice(-INFO_REMARKS);
    left.remarks = `the ${o.remarks.length - INFO_REMARKS} oldest of ${o.remarks.length}`;
  }
  return Object.keys(left).length ? { ...out, left_out: { ...left, all: `${cli} info ${o.id} --json --full` } } : o;
}

/** The error for a field the task does not have, with the fields it has (names only), so the next call is right. */
export const unknownFieldText = (o, field) => `${o.id} does not have the field ${field}. It has: ${Object.keys(o).sort().join(', ')}`;

/** `ravenseat info` (the usage is at the top of queue.mjs). */
export function cmdInfo() {
  // ---- Fixed lookups instead of `node -e` against queue.json ----
  const id = positional(1, ['--field'])[0];
  if (!id) die('info <id> [--field <name>] [--json [--full]] [--history | --discussion]');
  // An archived task (lib/queueArchive.js, history.archiveDoneAfterDays) is shown read-only, with a line that says so.
  const infoQueue = qa().withArchive(read(), FOLDER);
  const o = infoQueue.tasks.find((x) => x.id === id);
  if (!o && a.includes('--discussion')) die(`--discussion is for tasks, and ${id} is not a task.`);
  // No task: a plan entry or a finding is shown as `plan get` shows it, any other id is unknown (cli/plans.mjs, loaded
  // only here so show and state do not pay for it). An id with a ":" is first looked up as a fetched issue, linear:ENG-12
  // (cli/issues.mjs). The caller need not wait: nothing else runs after it.
  if (!o) {
    const isIssue = id.includes(':') ? import('./issues.mjs').then((m) => m.infoIssue(id)) : Promise.resolve(false);
    return isIssue.then((shown) => shown || import('./plans.mjs').then((m) => m.infoPlanEntry(id)));
  }
  if (a.includes('--discussion')) {
    // What was said about the task and what came of it (lib/taskDiscussion.js), the same list as the board's Discussion.
    const TD = require('./lib/taskDiscussion.js');
    const d = TD.taskDiscussion({ task: o, queue: infoQueue, readFindings: () => flog().read(null, { includeArchive: true }).rows });
    if (a.includes('--json')) console.log(JSON.stringify(d, null, 2));
    else for (const l of TD.discussionLines(d)) console.log(l);
    return;
  }
  if (a.includes('--history')) {
    // J5: what happened with the task, oldest first (lib/taskHistory.js); --json gives the steps as data.
    const h = historyOf(o, infoQueue);
    if (a.includes('--json')) console.log(JSON.stringify(h, null, 2));
    else for (const l of hist().historyLines(h)) console.log(l);
    return;
  }
  if (o.archived && !val('--field') && !a.includes('--json')) console.log(archivedLine(o));
  const field = val('--field');
  if (field) {
    const v = L.infoField(o, field);
    if (v === undefined) die(unknownFieldText(o, field));
    console.log(L.infoValueText(v));
  } else if (a.includes('--json')) console.log(JSON.stringify(a.includes('--full') ? o : infoJson(o), null, 2));
  else
    for (const l of L.infoView(o, {
      fixedBy: FX.fixedBy(id, infoQueue.tasks),
      delivery: require('./lib/shipState.js').deliveryNow(o, { folder: FOLDER, timeLog: TIME_LOG }),
      // The minute estimate and the calibrated cost estimate (lib/costEstimate.js); not for records outside the queue.
      costEstimate: L.isExternalRow(o) ? null : CE.calibratedCost(o, CE.costModel(infoQueue)),
      minutes: L.isExternalRow(o) ? null : require('./lib/queueSchedule.js').shownMinutes(infoQueue)(o),
    }))
      console.log(l);
  const typeLine = field || a.includes('--json') ? null : require('./lib/taskTypes.js').infoLine(o, { cfg: CONFIG, queue: infoQueue });
  if (typeLine) console.log(typeLine);
}

/** `ravenseat activeOnes` (the usage is at the top of queue.mjs). */
export function cmdActiveOnes() {
  for (const l of L.activeLines(read())) console.log(l);
}

/** `ravenseat explain <id> [--json]`: why one task stands where it stands (lib/logic/explain.js). Read-only. */
export function cmdExplain() {
  const id = positional(1, [])[0];
  if (!id) die('explain <id> [--json]');
  const queue = read();
  const o = queue.tasks.find((x) => x.id === id);
  if (!o) {
    // Archived (lib/queueArchive.js): finished, so nothing holds it; said plainly instead of "unknown".
    const arch = qa().lookup(FOLDER, id);
    if (!arch) die(`Unknown task ${id}`);
    const verdict = `archived (read-only): ${arch.status}, moved to the archive ${arch.archived_at ?? ''}`.trim();
    const lines = [archivedLine(arch), `${CLI} info ${id} shows the task as it was.`];
    if (a.includes('--json')) console.log(JSON.stringify({ id, status: arch.status, archived: true, verdict, lines }, null, 2));
    else {
      console.log(`${id} (${arch.status}): ${verdict}`);
      for (const l of lines) console.log(`  ${l}`);
    }
    return;
  }
  const EX = require('./lib/logic/explain.js');
  const active = o.status === 'running' || o.status === 'review';
  const uncommitted = o.status === 'waiting' ? uncommittedPaths() : [];
  const r = EX.explainTask(queue, id, {
    L,
    uncommitted,
    skip: o.status === 'waiting' ? triageState(queue, { uncommitted }).skip : null,
    dailyUsage: o.status === 'waiting' ? dailyUsageFor(queue) : undefined,
    activity: active ? activityFor(queue, o) : null,
  });
  if (a.includes('--json')) {
    console.log(JSON.stringify(r, null, 2));
    return;
  }
  console.log(`${id} (${r.status}): ${r.verdict}`);
  for (const l of r.lines) console.log(`  ${l}`);
}
