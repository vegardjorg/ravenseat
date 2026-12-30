// =============================================================
// cli/tracks.mjs: the shared helpers for running tracks: time log, migration numbers, load, usage, transcripts and measurements.
//
// logTime (log-time.mjs), the migration number blocks (highestMigr, takenForMigr), the load measurement and slot line,
// the daily usage and cost estimate state, the agent transcripts and the measured cost of a task, the scratchpad and
// the deliveries, the tracks without an agent or without a sign of life, and the start bookkeeping (markStarted,
// logStart, makeTrackBlocks). Several command modules need them (show, state, next, start, fill, receive, merge,
// set, cost, cloud), so they live here and not in one of them.
//
// Why a module: queue.mjs was one file of about 6,300 lines. It is now a thin entry point (the usage comment and the
// dispatch on the command word) plus the modules in cli/. The code was moved as it was: same output, exit codes and files.
//
// Used by: cli/view.mjs, cli/run.mjs, cli/merge.mjs, cli/taskEdit.mjs, cli/tasks.mjs, cli/cost.mjs, cli/cloud.mjs, cli/orchestrator.mjs.
// Tested in: lib/__tests__/queueNoAgent.test.ts, queueSilent.test.ts, queueLoadLimit.test.ts, queueMigrBlock.test.ts, loadSlots.test.ts,
//   gitShare.test.ts, contextGuard.test.ts and the other tests that spawn queue.mjs.
// =============================================================

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import {
  branchFor, CE, CONFIG, CLI, die, edit, FOLDER, G, GIT_ROOT, gitRead, HERE, L, LS, MAIN_TREE, measureLoadNow, MIGR, missionFile, read, readCursor,
  require, TIME_LOG, TK, val, values,
} from './context.mjs';
import { missionLinkLines } from './taskLinksCheck.mjs';

// Loaded on first use (SPD-6): most commands import this module for one helper and never touch the attempts or the
// client adapters. The paths stay static strings, so scripts/test-changed.mjs still follows them; require caches.
const at = () => require('./lib/logic/attempt.js');
const cl = () => require('./lib/clients/index.js');
/** The cap of the log-time.mjs child (LH-T6): one line in the time log, so a hung child is cut and the queue goes on. */
const LOG_TIME_TIMEOUT_MS = 120_000;

export function logTime(id, event, remark) {
  try {
    execFileSync(
      process.execPath,
      [
        path.join(HERE, 'log-time.mjs'),
        'queue',
        id,
        event,
        '--remark',
        remark,
      ],
      {
        stdio: 'ignore',
        timeout: LOG_TIME_TIMEOUT_MS,
        killSignal: 'SIGKILL',
      },
    );
  } catch {
    /* the time log is an aid; the queue must not stop if it fails (or hits its cap, LH-T6) */
  }
}
/**
 * The highest migration number in config().migrations.folder (the first group in filePattern), or 0 when the migration flow is
 * off or the folder is missing. Used by init and next-migr.
 */
export function highestMigr(root = MAIN_TREE) {
  if (!MIGR.folder) return 0;
  const dir = path.join(root, MIGR.folder);
  const pattern = new RegExp(MIGR.filePattern ?? String.raw`^(\d+)_.*\.sql$`);
  let max = 0;
  if (!fs.existsSync(dir)) return 0;
  for (const f of fs.readdirSync(dir)) {
    const m = pattern.exec(f);
    if (m && Number.isSafeInteger(Number(m[1]))) max = Math.max(max, Number(m[1]));
  }
  return max;
}
/**
 * The blocks that are taken (queueLogic.takenBlocks): the migration files in the main tree, the blocks of tasks that
 * are not finished, and the blocks in the prompt files (`prompt-*.md`) in the scratchpads of active tasks and in
 * `scratch`. A file that cannot be read is skipped (the error never stops a start). Empty without a migration flow.
 */
export function takenForMigr(queue, { scratch = null, except = null } = {}) {
  if (!MIGR.folder) return [];
  const fileNrs = [];
  try {
    const pattern = new RegExp(MIGR.filePattern ?? '^(\\d+)_.*\\.sql$');
    for (const f of fs.readdirSync(path.join(GIT_ROOT, MIGR.folder))) {
      const m = pattern.exec(f);
      if (m && Number.isSafeInteger(Number(m[1]))) fileNrs.push(Number(m[1]));
    }
  } catch {
    // no migration folder yet: only the queue and the prompt files
  }
  const folders = new Set(
    [scratch, ...queue.tasks.filter((o) => !L.MIGR_FREE_STATUS.has(o.status)).map((o) => o.scratchpad)]
      .filter(Boolean)
      .map((m) => path.resolve(m)),
  );
  const prompts = [];
  for (const m of folders) {
    let names = [];
    try {
      names = fs.readdirSync(m).filter((f) => /^prompt-.+\.md$/.test(f));
    } catch {
      continue;
    }
    for (const n of names) {
      try {
        prompts.push({ name: n, text: fs.readFileSync(path.join(m, n), 'utf8') });
      } catch {
        // locked or gone: skip
      }
    }
  }
  return L.takenBlocks({ tasks: queue.tasks, fileNrs, prompts, except });
}
/** "3450–3459 task A-1, 3460–3469 prompt-B.md" for the blocks a start skipped or a move hit. */
export const blockList = (list) => [...new Set(list.map((h) => `${h.from}–${h.to} ${h.source}`))].join(', ');
/**
 * The load now for the load guard (queueLogic.loadGuard) and the adaptive slots (lib/loadSlots.js): free memory in
 * percent, and CPU busy in percent only when the CPU thresholds are set (a ~200 ms sample). An error in the
 * measurement gives null, and null never stops or limits. QUEUE_LOAD="free=<pct>,cpu=<pct>" replaces it (tests).
 * @returns {{ freeMemoryPct: number|null, cpuPct: number|null }}
 */
export function measureLoad() {
  // The body lives in context.mjs (measureLoadNow), so parallelWarning there can measure without importing this module.
  return measureLoadNow();
}
/** One line when the load limits the slots ("LOAD: 2 of 5 slots: free memory 18 % (all slots from 40 %)."), or null. */
export function loadSlotsLine(queue, load) {
  if (!load) return null;
  try {
    // IN-14 (#51): below the hard limit with no track running, the guard lets one through; its note says why.
    const idle = L.loadGuard(queue, load).note;
    if (idle) return idle;
    const ls = L.loadSlotsFor(queue, load);
    // "now", not capacity, and who uses the memory (lib/loadSlots.js loadLine, finding #17).
    return LS.loadLine(ls, L.spaceUse(queue).agents);
  } catch {
    return null; // never let the explanation stop a command
  }
}
export const minutes = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 60_000);
/**
 * Today's usage in USD (Norwegian day), only when a dailyBudget is set (otherwise the log is not read). If the log cannot
 * be read, the usage is unknown: that is reported on stderr (the budget guard then cannot kick in), and the number becomes 0.
 * `log`: the command's one read (timeLogOnce); else read here.
 */
export function dailyUsageFor(queue, { log = null } = {}) {
  if (queue?.limits?.dailyBudget == null) return undefined;
  try {
    // Only today matters: the archives that ended before the last two days (and the margin) are not read.
    const rows = log ? log.rowsOrThrow() : readTimeLogOrThrow({ from: Date.now() - USAGE_WINDOW_MS });
    return TK.dailyUsage(rows, TK.dayFor(new Date().toISOString()));
  } catch (e) {
    console.error(
      `WARNING: could not find the usage in ${TIME_LOG} (${e?.code ?? e?.message}); the budget guard assumes 0 USD today.`,
    );
    return 0;
  }
}
/**
 * The cost model from the measured tasks only (CLW-4): an older $0 stored for a task whose client reports no token use
 * (lib/costMeasures.js measuredQueue) never pulls a class median down. The tasks stay, so times still count. With the
 * archived tasks (lib/queueArchive.js withArchive, idempotent): done work moves to queue-archive.json.
 */
const measuredCostModel = (queue) =>
  CE.costModel(require('./lib/costMeasures.js').measuredQueue(require('./lib/queueArchive.js').withArchive(queue, FOLDER), { drop: false }).queue);
/** The summed calibrated cost estimate (USD) of what selectNext would start now (lib/costEstimate.js). */
export function nextCostUsd(queue, uncommitted, model = measuredCostModel(queue)) {
  return L.selectNext(queue, Date.now(), { uncommitted }).reduce(
    (s, v) => s + CE.calibratedCost(queue.tasks.find((o) => o.id === v.id), model).usd,
    0,
  );
}
/**
 * The `costEstimate` field in `state`: the calibrated model per class (window, sample, median USD, factor, measured or
 * model), the tasks that can start now with their estimate, the sum, and the daily budget outlook when a budget is set.
 */
export function costEstimateState(queue, uncommitted, usage) {
  const model = measuredCostModel(queue);
  // uncommitted null = a guard stops new starts: nothing would start, so no next list.
  const can = uncommitted == null ? [] : L.selectNext(queue, Date.now(), { uncommitted });
  const next = can.map((v) => {
    const c = CE.calibratedCost(queue.tasks.find((o) => o.id === v.id), model);
    return { id: v.id, class: v.class, estimate_min: v.estimate, usd: c.usd, source: c.source, basis: c.basis };
  });
  const nextUsd = Math.round(next.reduce((s, x) => s + x.usd, 0) * 100) / 100;
  return {
    windowDays: model.windowDays,
    minSample: model.minSample,
    perClass: model.classes,
    next,
    nextUsd,
    budget: CE.budgetOutlook(L.budgetGuard(queue, usage), nextUsd),
  };
}
// ---- The orchestrator's routine as a script and cost per task ---------------------------------------------
// The agent transcripts, through the client of the row or attempt (lib/trackActivity.js transcriptFinder over
// lib/clients/index.js transcriptsOf, HN-2; no row or no client is the legacy client, Claude, as hook-time.mjs writes).
// QUEUE_TRANSCRIPTS overrides (tests). Made at first use (SPD-6), not at import: each client's folder is read once.
let finderAt;
// As in hook-time.mjs: huge transcripts are not analyzed (the time log's last row is used instead).
const MAX_TRANSCRIPT = 300 * 1024 * 1024;
/**
 * The path to the transcript for an agent, or null. `rowOrAttempt` names its client ({ client }): null when that client
 * keeps no transcript (Codex, Antigravity today), so a reader says unknown instead of reading a Claude path.
 */
export function findTranscript(agentId, rowOrAttempt = null) {
  finderAt ??= require('./lib/trackActivity.js').transcriptFinder(MAIN_TREE);
  return finderAt(agentId, rowOrAttempt);
}
/**
 * One streamed pass over an agent's transcript (TM-1: never the whole file in memory; readLines and
 * timeCost.transcriptDigest): { stat, text }, where stat is the analysis and text a small JSONL with the mission row and
 * the last answer row (all the text readers here use). Null when the file is missing, empty or too large.
 * `row` is the agent's time log row: its client reads the file (no client: the legacy one, Claude), never the host.
 */
function readTranscript(filePath, row = null) {
  try {
    if (!filePath || fs.statSync(filePath).size > MAX_TRANSCRIPT) return null;
    const tr = cl().transcriptsOf(row);
    if (typeof tr?.readLines !== 'function') return null;
    const d = TK.transcriptDigest(tr.readLines(filePath), { idleGapMin: idleGapMin(), client: row });
    return d.lines ? d : null;
  } catch {
    return null;
  }
}
/** The last answer of an agent from taskAgents, read with its row's client (logic/results.js lastAnswer). */
const answerOf = (a) => L.lastAnswer(a.text, { client: a.row ?? null });
/**
 * The rows in the time log, across its monthly archives (lib/timeLogArchive.js, owner decision B5). `from` (ms or ISO)
 * is the start of the caller's window: archives that ended well before it are not read. Throws when there is no log.
 */
export function readTimeLogOrThrow({ from = null } = {}) {
  return TK.readRows(require('./lib/timeLogArchive.js').readText(TIME_LOG, { from }));
}
/** The rows in the time log (empty list when it cannot be read); `from` as in readTimeLogOrThrow. */
export function readTimeLog({ from = null } = {}) {
  try {
    return readTimeLogOrThrow({ from });
  } catch {
    return [];
  }
}
/** The window for the rows of active tasks' agents (lib/timeLogArchive.js activeFrom). */
export const activeFrom = (tasks) => require('./lib/timeLogArchive.js').activeFrom(tasks);
/** How far back dailyUsageFor reads. */
const USAGE_WINDOW_MS = 2 * 86_400_000;
/**
 * The time log for ONE command that only reads (show, state, decide), read at the first ask and then kept: the track
 * checks and the budget share the rows. It starts at the earliest time one of them needs: the active tasks' first start,
 * and two days back with a dailyBudget. A failed read is kept too: `rows()` is then empty, as readTimeLog, and
 * `rowsOrThrow()` throws the same error, as readTimeLogOrThrow. Never for a command that waits or writes to the log.
 */
export function timeLogOnce(queue, { read = readTimeLogOrThrow, now = Date.now() } = {}) {
  let kept = null;
  const ask = () => {
    if (kept) return kept;
    const active = (queue?.tasks ?? []).some((o) => ['running', 'review', 'picked'].includes(o?.status));
    const starts = active ? [activeFrom(queue.tasks)] : [];
    if (queue?.limits?.dailyBudget != null) starts.push(now - USAGE_WINDOW_MS);
    // activeFrom null: an active task without a start time, so everything is read.
    const from = !starts.length || starts.includes(null) ? null : Math.min(...starts);
    try {
      kept = { rows: read({ from }) };
    } catch (error) {
      kept = { rows: [], error };
    }
    return kept;
  };
  return {
    rows: () => ask().rows,
    rowsOrThrow() {
      const { rows, error } = ask();
      if (error) throw error;
      return rows;
    },
  };
}
/**
 * The agents that belonged to the task, with the transcript when it exists: the certain ones from the time log, plus the uncertain ones (unknown
 * track label) when their mission mentions the task id (queueLogic.agentsForTask and mentionsTask).
 */
export function taskAgents(o, to = new Date().toISOString()) {
  const from = o.started ?? o.picked_at ?? o.added_at ?? null;
  // Killed agents first (start row, no done row): their done row makes them part of the task like any other agent.
  recordKilledAgents(o, to);
  const { secure, uncertainOnes } = L.agentsForTask(readTimeLog({ from }), o.id, { from, to });
  // A launched Codex or Antigravity run has no usage in its rows, so agentsForTask leaves it out. When the task's newest
  // attempt is in such a client, an agent from before it is marked superseded: its answer is an older round's. A killed
  // agent's row carries the time it was found, not when it stopped, and is never that attempt's.
  const newest = at().current(o);
  const since = newest && !cl().transcriptsOf(newest) ? Date.parse(newest.reserved) : NaN;
  const isOld = (row) => {
    const at = Date.parse(row.time);
    return Number.isFinite(since) && (row.killed === true || !Number.isFinite(at) || at < since);
  };
  const out = [];
  for (const a of [...secure,...uncertainOnes.map((x) => ({ ...x, uncertain: true }))]) {
    const filePath = findTranscript(a.agent, a.row);
    const d = readTranscript(filePath, a.row);
    const text = d?.text ?? null;
    // The mission names the task as a word or in the reviewer's path (logic/results.js missionNamesTask).
    if (a.uncertain && !L.missionNamesTask(text, o.id)) continue;
    // text: the mission and last answer rows only (readTranscript); stat: the analysis of the whole transcript.
    out.push({ ...a, path: filePath, text, stat: d?.stat ?? null, ...(isOld(a.row) ? { superseded: true } : {}) });
  }
  return out;
}
// ---- Killed agents (transcript metrics): kept apart to keep merges simple ----
/** The idle threshold for active time: fixed at 5 minutes (TK.IDLE_GAP_MIN; metrics.idleGapMin is retired), as in hook-time.mjs. */
const idleGapMin = () => TK.IDLE_GAP_MIN;
/**
 * A transcript written this recently may belong to an agent that is still alive (its SubagentStop has not come yet);
 * it is left for the next measurement.
 */
const KILLED_QUIET_MS = 2 * 60_000;
/**
 * Writes a done row with `killed: true` (lib/timeLogRows.js killedDoneRow) for each agent of task `o` that has a start
 * row and no done row: an agent that was stopped, crashed or killed without SubagentStop, whose cost would otherwise be
 * lost. The analysis is of what its transcript holds. The agent belongs to the task when the mission's track label is
 * the task (or a fix round of it) or the mission mentions the task id. Called by taskAgents, so `receive`, `set done`
 * and `cost measure` all run it. A later real done row is cumulative too, so the readers count only its growth.
 * Never throws (the measurement must not stop the command); returns the rows written.
 */
export function recordKilledAgents(o, to = new Date().toISOString()) {
  try {
    const TLR = require('./lib/timeLogRows.js');
    const from = o.started ?? o.picked_at ?? o.added_at ?? null;
    const isId = (x) => x === o.id;
    const rows = [];
    for (const start of TLR.agentsWithoutDone(readTimeLog({ from }), { from })) {
      if (to && Date.parse(start.time) > Date.parse(to)) continue;
      const filePath = findTranscript(start.agent_id, start);
      if (!filePath) continue;
      if (Date.now() - fs.statSync(filePath).mtimeMs < KILLED_QUIET_MS) continue;
      const d = readTranscript(filePath, start);
      if (!d) continue;
      const { stat } = d;
      const firstMessage = L.firstUserMessage(d.text);
      const belongs =
        (stat.track && TK.taskIdFor(stat.track, isId) === o.id) ||
        (firstMessage != null && L.mentionsTask(firstMessage, o.id));
      if (belongs) rows.push(TLR.killedDoneRow({ start, stat }));
    }
    if (rows.length) TLR.appendRows(TIME_LOG, rows);
    return rows;
  } catch {
    return []; // error-ignored: a killed agent's row is for measurement only
  }
}
/** The cost of the task (queueLogic.sumCost): the transcript when it exists, otherwise the last row in the time log. */
function measureCost(agents) {
  return L.sumCost(
    agents.map((a) => {
      if (a.stat || a.text) {
        const t = a.stat ?? TK.analyzeTranscript(a.text, { idleGapMin: idleGapMin(), client: a.row ?? null });
        // Time spent = active time (idle gaps left out); older analyses without it use the wall time.
        const seconds = t.active_s ?? t.duration_s;
        return {
          agent: a.agent,
          type: a.type,
          tokens: t.tokens,
          model: t.model,
          byModel: t.byModel,
          turns: t.modelTurns,
          minutes: seconds != null ? seconds / 60 : null,
          // The reviewer's FINDINGS numbers per agent (the helper measurement, queueHelpers.helperStatistics).
          findings: L.REVIEWER_TYPES.includes(a.type) ? L.parseFindings(answerOf(a)) : null,
          thinking_tokens: t.thinking_tokens,
          thinking_turns: t.thinking_turns,
          cc_version: t.cc_version,
          source: 'transcript',
        };
      }
      return {
        agent: a.agent,
        type: a.type,
        tokens: a.row.tokens,
        model: a.row.model,
        byModel: a.row.byModel ?? null,
        turns: a.row.modelTurns,
        minutes: (a.row.active_s ?? a.row.duration_s) != null ? (a.row.active_s ?? a.row.duration_s) / 60 : null,
        thinking_tokens: a.row.thinking_tokens ?? null,
        thinking_turns: a.row.thinking_turns,
        cc_version: a.row.cc_version ?? null,
        source: 'timeLog',
      };
    }),
  );
}
/**
 * The last answer from the newest track agent (track or track-d). Null when that one has no readable answer: its report
 * file then decides, never an older round's answer.
 */
export function lastTrackReply(agents) {
  const [newest] = agents
    .filter((a) => TK.isBuildAgent(a.type))
    .sort((x, y) => Date.parse(y.row.time) - Date.parse(x.row.time));
  return newest?.text && !newest.superseded ? answerOf(newest) || null : null;
}
/** Git with a large buffer (the diffs in the review package); null on error. `buffer: true` gives the bytes (git show of a file). */
// core.quotepath=off: the path lists (name-status, numstat) give non-ASCII paths as they are (review 2026-11-11, S1).
export function gitLarge(args, { buffer = false } = {}) {
  try {
    return execFileSync('git', ['-c', 'core.quotepath=off', ...args], {
      cwd: GIT_ROOT,
      encoding: buffer ? 'buffer' : 'utf8',
      maxBuffer: 1 << 28,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return null;
  }
}
/**
 * One file at a commit (lib/gitShow.js): the text (a Buffer with buffer), null when the commit is fine and the path is
 * not in it, and a thrown GitReadError for any other git failure (a bad object, a time-out), never read as missing.
 */
export function gitShowAt(rev, filePath, { buffer = false } = {}) {
  return require('./lib/gitShow.js').showAt(rev, filePath, { cwd: GIT_ROOT, buffer });
}
// ---- The scratchpad and the tracks' work folders (SCRATCH-OUT-TEMP; the rules are in lib/scratchRoots.js) ----
const SCR = require('./lib/scratchRoots.js');
const SCR_AT = { folder: FOLDER, gitRoot: GIT_ROOT };
/** The scratchpad when none is named and none is saved on the task, in the queue data folder. */
export const DEFAULT_SCRATCH = SCR.defaultScratch(FOLDER);
/** Is `root` the default scratchpad in the data folder? */
export const isDefaultScratch = (root) => SCR.isDefaultScratch(root, FOLDER);
/** The scratchpad this command was given (--scratchpad, otherwise QUEUE_SCRATCHPAD), or null. */
export const namedScratch = () => val('--scratchpad') ?? process.env.QUEUE_SCRATCHPAD ?? null;
/**
 * The orchestrator's scratchpad: the named one, otherwise `reserve` (saved on the task), otherwise DEFAULT_SCRATCH. Null
 * only for an empty name (`--scratchpad ""`), which the callers refuse.
 */
export function scratchpadFor(reserve = null) {
  const s = namedScratch() ?? (reserve || DEFAULT_SCRATCH);
  return s ? path.resolve(s) : null;
}
export const { ownRunFolder } = SCR;
/** The temp work root, made once per command: where the usual one is not ours, each call would make a new folder. */
let madeWorkRoot = null;
/** The root of the tracks' own work folders for a scratchpad root: in the temp folder for DEFAULT_SCRATCH, else the root. */
export const workRootFor = (scratch, o = null) =>
  o ? SCR.workRootFor(scratch, { ...SCR_AT, ...o }) : isDefaultScratch(scratch) ? (madeWorkRoot ??= SCR.tempRunFolder(SCR_AT)) : scratch;
/** Report roots with the temp work root in front when DEFAULT_SCRATCH is one of them. */
export const withWorkRoot = (roots, o = {}) => SCR.withWorkRoot(roots, { ...SCR_AT, ...o });
/**
 * Keeps a copy of a track's result files (the report, the handover) in the data folder, so a reboot that clears the temp
 * folder takes neither. Only for a task whose saved scratchpad is the default, and only the result files (scratchRoots.js
 * RESULT_FILES) in the task's own folder under the work root (ownResult); any other file is skipped. Until then the
 * readers (this file, the board, takeover, the stop hook) find the result in the work root itself (withWorkRoot).
 * The work root is named by the file's own place (keptCopyOf): one with a random name (Linux, macOS) is found by no look
 * for the usual one, so its results were never copied (PL-FINDING-453). `at` is for the tests.
 */
export function keepResult(o, files, at = SCR_AT) {
  if (!SCR.isDefaultScratch(o?.scratchpad, at.folder)) return;
  const to = SCR.defaultScratch(at.folder);
  for (const file of files) {
    const kept = SCR.keptCopyOf(file, at);
    if (!kept) continue;
    const from = path.resolve(file, ...path.relative(to, kept).split(path.sep).map(() => '..'));
    for (const l of SCR.keepCopies([file], { id: o.id, from, to })) console.error(l);
  }
}
/** The work folder a report's folder stands for: the copy in the data folder means the same place under the work root. */
export const workFolderOf = (folder) => SCR.moved(folder, DEFAULT_SCRATCH, workRootFor(DEFAULT_SCRATCH)) ?? folder;
/**
 * The hint after "Needs --scratchpad <folder>" (CMD-HINTS-1, for resume in cli/run.mjs): the exact command again with
 * the scratchpad root the queue saw last (the newest started task that saved one), so a slip is one copy, not a round
 * trip. Empty when no task saved one. `args` are the command and its words as typed (`a` in cli/context.mjs).
 * @param {{ tasks?: { scratchpad?: string|null, started?: string|null }[] }} queue
 * @param {string[]} args
 * @returns {string}
 */
export function scratchpadHint(queue, args) {
  const last = (queue?.tasks ?? [])
    .filter((o) => typeof o?.scratchpad === 'string' && o.scratchpad)
    .sort((x, y) => String(y.started ?? '').localeCompare(String(x.started ?? '')))[0];
  if (!last) return '';
  const words = (args ?? []).map((w) => (/^[\w.,:/\\=-]+$/.test(w) ? w : `"${String(w).replace(/"/g, '\\"')}"`));
  return `\nThe last scratchpad the queue saw: ${CLI} ${words.join(' ')} --scratchpad "${last.scratchpad}"`;
}
/**
 * A question id typed with a suffix (CMD-HINTS-1, for resolve in cli/owner.mjs): `resolve QUICK-FAIL-2.q1` when the
 * question is QUICK-FAIL-2. Returns the refusal with the exact command for the first such id, else null. Only an id that
 * is no question while the id without `.q<n>` (or `#<n>`, `/q<n>`) is one counts; a real question id always resolves.
 * @param {{ question?: Record<string, unknown> }} queue
 * @param {string[]} ids the question ids given
 * @param {string[]} args the command and its words as typed (`a`), repeated with the id fixed
 * @returns {string | null}
 */
export function questionIdSlip(queue, ids, args) {
  const q = queue?.question ?? {};
  const base = (id) => String(id).replace(/(?:\.|#|\/)q?\d+$/i, '');
  const slip = (ids ?? []).find((id) => !Object.hasOwn(q, id) && base(id) !== id && Object.hasOwn(q, base(id)));
  if (!slip) return null;
  const words = (args ?? []).map((w) => (w === slip ? base(slip) : /^[\w.,:/\\=-]+$/.test(w) ? w : `"${String(w).replace(/"/g, '\\"')}"`));
  return `Nothing resolved: ${slip} is not a question; the question is ${base(slip)}. Run:\n  ${CLI} ${words.join(' ')}`;
}
// ---- Adoption: deliveries without <task-notification> (a new session has adopted the tracks) ----
/** The roots where the track folder can lie: the orchestrator's (named or the default), the task's saved one, the work root. */
export const trackRoots = (o) => withWorkRoot([scratchpadFor(), o?.scratchpad ?? null]);
/**
 * The deliveries that have not been received, each task once: an active one (running, review; not picked) with a
 * track-result.md (queueLogic.assessDelivery), and a picked one handed in with `ravenseat deliver` (lib/logic/pick.js
 * awaitingReceive), with or without a report. A fix round clears picked_by, so then only the round's own report counts.
 * Left out: a builder of our own runner that is gone (clientRunner.js endedWithoutDelivery); its GONE line says resume.
 */
export function findDeliveries(queue) {
  const { awaitingReceive } = require('./lib/logic/pick.js');
  const { endedWithoutDelivery } = require('./lib/clientRunner.js');
  return queue.tasks
    .filter((o) => ['running', 'review'].includes(o.status) && (!o.picked_by || awaitingReceive(o)))
    .map((o) => {
      const { report } = trackReport(o);
      const d = L.assessDelivery(o, report) ?? (o.picked_by ? handedIn(o, report) : null);
      return d && endedWithoutDelivery(o, { limits: queue.limits }) ? null : d;
    })
    .filter(Boolean);
}
/**
 * The delivery row of a task handed in with `ravenseat deliver` that has no report newer than the hand-in. No RESULT line,
 * so lib/autonomy.js never receives it by itself. Its time is one ms after deliveryBase: receiveDoubt reads a delivery at
 * or before the base as already received, and the pulse would then hide its RECEIVE line.
 */
function handedIn(o, report) {
  const mtimeMs = L.deliveryBase(o) + 1;
  return {
    id: o.id,
    taskStatus: o.status,
    status: 'handed in',
    line: `handed in with ${CLI} deliver (picked by ${o.picked_by})`,
    path: report?.path ?? 'no track-result.md',
    mtimeMs,
    new: mtimeMs > Number(o.report_seen ?? 0),
  };
}
/**
 * Prints the delivery lines. With `update` (pulse) report_seen is saved for the new ones under the lock, so the same
 * report is only reported as new once. An error never stops the pulse.
 */
export function deliveryWarning({ update = false } = {}) {
  try {
    const found = findDeliveries(read());
    for (const l of L.deliveryLines(found)) console.log(l);
    const fresh = found.filter((l) => l.new);
    if (update && fresh.length)
      edit((queue) => {
        for (const l of fresh) {
          const o = queue.tasks.find((x) => x.id === l.id);
          if (o) o.report_seen = Math.max(Number(o.report_seen ?? 0), l.mtimeMs);
        }
      });
    return found;
  } catch (e) {
    console.error(`(The delivery check failed: ${e?.message ?? e}; ${CLI} deliveries)`);
    return [];
  }
}
// ---- One git answer per question (GIT-SHARE-1) ----
// The checks below ask for the same worktree list and the same last commit several times in one command, and each ask
// is a new process. An answer is shared only while the ref files it came from are unchanged, so no caller has to say
// that it moved a ref: a commit, a switch or a worktree added by any step (or another session) is seen by itself.
// In memory only: gone when the command ends.
/**
 * What the answer to `args` depends on, read from the repository's own files; null when that is not known (another
 * question, a git variable that moves the repository, no .git in `root`, a reftable repo, a file that cannot be read).
 * The worktree list: every worktree's HEAD and folder. The sha of a worktree's branch is not in it, so a shared list is
 * right about paths and branches (all these checks use), not about `head`.
 */
function gitMark(root, args) {
  const list = args.join(' ') === 'worktree list --porcelain';
  const ref = args[0] === 'log' && args[1] === '-1' && args[2] === '--format=%ct' && args[4] === '--' && args.length === 5 ? args[3] : null;
  if (!list && !ref?.startsWith('refs/heads/')) return null;
  const text = (...p) => fs.readFileSync(path.join(...p), 'utf8');
  /** `fn()`, or `other` when the file or folder is not there; any other error goes up (then git is asked). */
  const orMissing = (fn, other) => {
    try {
      return fn();
    } catch (e) {
      if (e?.code === 'ENOENT') return other;
      throw e;
    }
  };
  try {
    if (require('./lib/gitHead.js').GIT_ENV.some((k) => process.env[k])) return null;
    let gitDir = path.join(root, '.git');
    if (fs.statSync(gitDir).isFile()) gitDir = path.resolve(root, text(gitDir).replace(/^gitdir: /, '').trim());
    const common = path.resolve(gitDir, orMissing(() => text(gitDir, 'commondir').trim(), '.'));
    if (fs.existsSync(path.join(common, 'reftable'))) return null;
    if (list) {
      const dir = path.join(common, 'worktrees');
      const names = orMissing(() => fs.readdirSync(dir), []).sort();
      return JSON.stringify([text(common, 'HEAD'), ...names.map((n) => [n, text(dir, n, 'HEAD'), text(dir, n, 'gitdir')])]);
    }
    const loose = orMissing(() => text(common, ref).trim(), null);
    if (loose != null) return /^[0-9a-f]{40,64}$/.test(loose) ? loose : null;
    const packed = fs.statSync(path.join(common, 'packed-refs'), { bigint: true });
    return `packed ${packed.ino} ${packed.size} ${packed.mtimeNs}`;
  } catch {
    return null; // error-ignored: not sure, so git is asked
  }
}
/**
 * `git` (as gitRead: args to stdout, null on failure) for the repository in `root`, asked once per question while its
 * mark stands (gitMark, taken before git runs). A failed call is never kept.
 * @param {(args: string[]) => string|null} git
 * @param {string} root
 */
export function shareGit(git, root) {
  const kept = new Map();
  return (args) => {
    const mark = gitMark(root, args);
    if (mark == null) return git(args);
    const key = args.join('\0');
    const hit = kept.get(key);
    if (hit?.mark === mark) return hit.out;
    const out = git(args);
    if (out == null) kept.delete(key);
    else kept.set(key, { mark, out });
    return out;
  };
}
let gitSharer = null;
/** gitRead for the checks in this file, shared within the command. */
const gitShared = (args) => (gitSharer ??= shareGit(gitRead, GIT_ROOT))(args);
/** The time of the newest commit on a task's branch in ms, or null. */
function lastCommitMs(o) {
  const s = String(gitShared(['log', '-1', '--format=%ct', `refs/heads/${o.branch}`, '--']) ?? '').trim();
  return /^\d+$/.test(s) ? Number(s) * 1000 : null;
}
/**
 * Tracks no agent works on (queueLogic.noAgentTracks): marked running with no worktree on the branch and no report from
 * this start, or an attempt or round that no agent ever took.
 * Read-only; `show`, `state` and `orchestrator pulse` use it, so the check also runs after every compaction (the
 * after-compact hook includes `show`). An error never stops the command it is attached to.
 * `rows`: a function giving the time log rows (timeLogOnce); else read here. They must reach back before the first active
 * start, as activeFrom's do: an older agent's start row says that the start hook works (reservedWithoutAgent).
 */
export function findWithoutAgent(queue, { rows = null } = {}) {
  try {
    const worktreeBranches = new Set(G.readWorktrees(gitShared).map((w) => w.branch).filter(Boolean));
    return L.noAgentTracks(queue, {
      worktreeBranches,
      reportOf: (o) => trackReport(o).report,
      rows: rows ?? (() => readTimeLog({ from: activeFrom(queue.tasks) })),
      lastCommitMs,
      // PULSE-AGENT-1: only asked for a task that would get the NO AGENT line.
      activityMs: (o) => activityFor(queue, o, { rows }).ms,
    });
  } catch (e) {
    console.error(`(The agent check failed: ${e?.message ?? e})`);
    return [];
  }
}
/**
 * The last sign of life of ONE active task and its source ({ ms, source }; ms null when nothing is found), measured
 * like findSilent but without a freshness cut, so the newest source wins (ravenseat explain). `rows` as in findWithoutAgent.
 */
export function activityFor(queue, o, { rows = null } = {}) {
  try {
    const ACT = require('./lib/trackActivity.js');
    const worktrees = G.readWorktrees(gitShared).filter((w) => w.branch);
    return ACT.lastActivity({
      branch: o.branch,
      worktree: worktrees.find((w) => w.branch === o.branch)?.path ?? null,
      trackDirs: trackRoots(o).map((r) => path.join(r, o.id)),
      agents: ACT.agentsByTask(rows ? rows() : readTimeLog({ from: activeFrom([o]) }), [o.id]).get(o.id) ?? null,
      findTranscript,
      git: gitShared,
    });
  } catch {
    return { ms: null, source: null };
  }
}

/** SLEEP-GAP-1: how long the machine slept in from..to (ms), from the stretches in stuck-sweep.json (lib/sleepGap.js). */
const sleptIn = (from, to) => require('./lib/sleepGap.js').sleptIn(require('./lib/stuckSweep.js').readMemory(FOLDER), from, to);

/**
 * Silent tracks (queueLogic.silentTracks): running, a worktree has the branch, but no sign of life for limits.silentMin
 * minutes. The last activity is measured by lib/trackActivity.js (commit, track folder, time log and transcript,
 * worktree mtime; it stops at the first fresh source). Read-only, like findWithoutAgent; an error never stops the command.
 * `rows`: a function giving the time log rows (pulse-check reads the log once, cli/pulseCheck.mjs pulseLog); else read here.
 * `withoutAgent`: the caller's findWithoutAgent list; else asked here, with a read of its own (the pulse's rows start too
 * late for it).
 */
export function findSilent(queue, { rows = null, withoutAgent = null } = {}) {
  try {
    const limitMin = L.silentMinFor(queue);
    if (!(limitMin > 0)) return [];
    const worktrees = G.readWorktrees(gitShared).filter((w) => w.branch);
    const worktreeBranches = new Set(worktrees.map((w) => w.branch));
    const candidates = L.silentCandidates(queue, worktreeBranches);
    if (!candidates.length) return [];
    const ACT = require('./lib/trackActivity.js');
    const now = Date.now();
    const freshMs = now - limitMin * 60_000;
    const agents = ACT.agentsByTask(
      rows ? rows() : readTimeLog({ from: activeFrom(candidates) }),
      candidates.map((o) => o.id),
    );
    const lastActivity = {};
    for (const o of candidates) {
      lastActivity[o.id] = ACT.lastActivity({
        branch: o.branch,
        worktree: worktrees.find((w) => w.branch === o.branch)?.path ?? null,
        trackDirs: trackRoots(o).map((r) => path.join(r, o.id)),
        agents: agents.get(o.id) ?? null,
        findTranscript,
        git: gitShared,
        freshMs,
      }).ms;
    }
    const list = L.silentTracks(queue, {
      worktreeBranches,
      lastActivity,
      hasReport: (o) => L.reportSinceStart(o, trackReport(o).report),
      now,
      limitMin,
      sleptMs: sleptIn,
    });
    if (!list.length) return list;
    // An old worktree can hold the branch of a track no agent took: that one has its own warning.
    const none = new Set((withoutAgent ?? findWithoutAgent(queue)).map((x) => x.id));
    const silent = list.filter((x) => !none.has(x.id));
    // The evidence snapshot (lib/silentSnapshot.js, silentSnapshot.enabled): one local, redacted, capped file per
    // silence, written by the first command that sees it; the SILENT line names it. It never stops the command.
    const SNAP = require('./lib/silentSnapshot.js');
    if (SNAP.settingsFrom(CONFIG).enabled) {
      snapshotSilent(silent, {
        capture: SNAP.capture,
        listProcesses: SNAP.listProcesses,
        detailsFor(x) {
          const o = candidates.find((c) => c.id === x.id);
          const a = agents.get(x.id);
          const ids = [...(a?.agents ?? [])];
          const newest = ids
            .map((id) => ({ id, p: findTranscript(id, { client: a?.clients?.get(id) ?? null }) }))
            .filter((t) => t.p)
            .map((t) => ({ ...t, ms: fs.statSync(t.p).mtimeMs }))
            .sort((p, q) => q.ms - p.ms)[0];
          return {
            dataFolder: FOLDER,
            worktree: worktrees.find((w) => w.branch === o?.branch)?.path ?? null,
            transcript: newest?.p ?? null,
            agent: newest?.id ?? null,
            client: a?.clients?.get(newest?.id) ?? null,
            config: CONFIG,
            now,
          };
        },
      });
      nameUnanswered(silent, { read: SNAP.unansweredIn, slept: sleptIn, now });
    }
    return silent;
  } catch (e) {
    console.error(`(The silence check failed: ${e?.message ?? e})`);
    return [];
  }
}
/**
 * TRACK-NO-KILL-1: sets x.unanswered to the call that got no answer, from the snapshot (its transcript tail is read once
 * per silence), with how long it has waited while the machine was awake. `read` and `slept` are seams for tests.
 */
export function nameUnanswered(silent, { read, slept, now }) {
  for (const x of silent ?? []) {
    const c = x.snapshot ? read(x.snapshot) : null;
    const since = Date.parse(c?.since ?? '');
    if (Number.isFinite(since)) x.unanswered = { ...c, waited_ms: Math.max(0, now - since - slept(since, now)) };
  }
}

/**
 * AUD-B5-1: the evidence snapshots of the silent tracks of ONE findSilent call (lib/silentSnapshot.js capture). The
 * machine's process list is read at most once for all of them (each read is a PowerShell call with an 8 s timeout on
 * Windows), and only when a snapshot is new. `detailsFor(x)` gives capture's other fields for one track. Sets
 * x.snapshot to the file. An error in one track never stops the others (capture never throws).
 */
export function snapshotSilent(silent, { capture, listProcesses, detailsFor }) {
  let procs = null;
  const processes = () => (procs ??= listProcesses());
  for (const x of silent ?? []) {
    const file = capture({ ...detailsFor(x), hit: x, processes });
    if (file) x.snapshot = file;
  }
  return silent;
}
/**
 * SPINNING tracks (lib/trackSpin.js): running with an agent worktree, busy, but no real work for limits.spinMin minutes
 * (only bookkeeping, waiting or repeated reads in the agent's newest transcript, and no commit). `silent` is the
 * caller's findSilent list (a SILENT track is not SPINNING). Read-only; an error never stops the command.
 * `rows`: a function giving the time log rows (pulse-check reads the log once, cli/pulseCheck.mjs pulseLog); else read here.
 */
export function findSpinning(queue, { silent = [], rows = null } = {}) {
  try {
    const SP = require('./lib/trackSpin.js');
    const limitMin = SP.spinMinFor(queue);
    if (!(limitMin > 0)) return [];
    const worktreeBranches = new Set(G.readWorktrees(gitShared).map((w) => w.branch).filter(Boolean));
    const candidates = L.silentCandidates(queue, worktreeBranches);
    if (!candidates.length) return [];
    const ACT = require('./lib/trackActivity.js');
    const agents = ACT.agentsByTask((rows ? rows() : readTimeLog({ from: activeFrom(candidates) })),candidates.map((o) => o.id));
    const measures = {};
    const lastCommit = {};
    const skip = new Set((silent ?? []).map((x) => x.id));
    for (const o of candidates) {
      if (skip.has(o.id)) continue;
      if (L.reportSinceStart(o, trackReport(o).report)) {
        skip.add(o.id);
        continue;
      }
      // The agent's newest transcript (a fix round's agent is newer than the first one).
      const a = agents.get(o.id);
      const newest = [...(a?.agents ?? [])]
        .map((id) => findTranscript(id, { client: a?.clients?.get(id) ?? null }))
        .filter(Boolean)
        .map((p) => ({ p, ms: fs.statSync(p).mtimeMs }))
        .sort((p, q) => q.ms - p.ms)[0];
      const m = newest ? SP.measure(newest.p, { attempt: SP.attemptClient(o) }) : null;
      if (!m) continue;
      measures[o.id] = m;
      lastCommit[o.id] = lastCommitMs(o);
    }
    return SP.spinningTracks(queue, { candidates, measures, lastCommit, skip, limitMin });
  } catch (e) {
    console.error(`(The spinning check failed: ${e?.message ?? e})`);
    return [];
  }
}
/**
 * `merge` stopped: open the blocker reason on the task (queueLogic.openBlock). Never stops the merge's own output.
 * MERGE-YES-PLAIN-1: tip, the commit the merge guard stopped, is kept in the blocker with the time of this stop
 * (lib/approval/ownerCall.js guardStop reads it).
 */
export function mergeBlock(id, code, note, { tip = null } = {}) {
  try {
    edit((queue) => {
      const o = queue.tasks.find((x) => x.id === id);
      const opened = o ? L.openBlock(o, code, { note }) : null;
      if (tip && opened?.block) opened.block.stop = { tip: String(tip), at: new Date().toISOString() };
      return null;
    });
    console.log(`Blocker ${code} opened on ${id} (ravenseat blockers; the next successful merge closes it).`);
  } catch (e) {
    console.error(`(Could not record the blocker: ${e?.message ?? e})`);
  }
}
// ---- Attempts (the rules in lib/logic/attempt.js) ----
/**
 * The report and handover for a task: its current attempt's folder when it names one, otherwise the mtime rule. When the
 * attempt's own report is gone with the temp folder, the copy kept in the data folder stands in for it (keepResult).
 */
export function trackReport(o, roots = trackRoots(o)) {
  const attempt = at().current(o);
  const find = (x) => L.findTrackReport(o.id, withWorkRoot(roots), undefined, undefined, x);
  const found = find(attempt);
  const own = attempt?.artifacts;
  if (found.report || !own?.report || !isDefaultScratch(o.scratchpad)) return found;
  // Also when the work root is gone with the temp folder (Linux, macOS: the owner check then finds none; scratchRoots.js).
  const kept = (file) => SCR.keptCopyOf(file, SCR_AT);
  if (!kept(own.report)) return found;
  const copy = find({ ...attempt, artifacts: { ...own, report: kept(own.report), handover: kept(own.handover) } });
  return { ...copy, handover: found.handover ?? copy.handover };
}
/** The label an agent's mission gives it, from its transcript; null when there is none yet. `row` names its client. */
function labelFromTranscript(agentId, row = null) {
  // Only the lines up to the mission row are read (the loop stops there; readLines closes the file).
  const filePath = findTranscript(agentId, row);
  const tr = filePath ? cl().transcriptsOf(row) : null;
  let first = null;
  for (const line of typeof tr?.readLines === 'function' ? tr.readLines(filePath) : []) {
    first = line.includes('"user"') ? L.firstUserMessage(line) : null;
    if (first != null) break;
  }
  return first ? TK.trackFromText(first) : null;
}
/**
 * The time log rows for deriving the attempts of `tasks`, with the labels the hook could not know yet (lib/logic/attempt.js
 * relabelRows). Read BEFORE the lock (the log can be large), and only when one of them has an open attempt, so a normal
 * start reads nothing. The hook only appends to the log: it never writes queue.json or waits for the lock.
 * HN-8b: a launched Codex or Antigravity run has no hook, so its missing rows are appended here (withLaunchedRows).
 */
export function attemptRows(tasks) {
  const open = tasks.filter((o) => at().hasOpen(o?.attempts));
  if (!open.length) return [];
  const from = Math.min(...open.flatMap((o) => o.attempts.filter((x) => x.state !== 'ended').map((x) => Date.parse(x.reserved))));
  const rows = withLaunchedRows(open, readTimeLog({ from }));
  const clients = cl().clientsByAgent(rows);
  return at().relabelRows(rows, (id) => labelFromTranscript(id, clients.get(id)), { from });
}
/** HN-8b: `rows` plus the rows the tasks' launched runs still miss (lib/trackActivity.js launchedRows), appended to the log. */
function withLaunchedRows(tasks, rows) {
  const missing = require('./lib/trackActivity.js').launchedRows(tasks, rows);
  if (!missing.length) return rows;
  require('./lib/timeLogRows.js').appendRows(TIME_LOG, missing);
  return [...rows, ...missing];
}
/** Brings a task's attempts up to date with the rows (the caller holds the lock). True when something changed. */
export function syncAttempts(o, rows) {
  const r = at().deriveRunning(o.attempts, rows, { taskId: o.id });
  if (r.changed) o.attempts = r.attempts;
  return r.changed;
}
/** Would a new attempt be refused? The running attempt that blocks it, after the rows, or null. Changes nothing on disk. */
export function runningAttempt(o, rows) {
  return at().startBlock(at().deriveRunning(o.attempts, rows, { taskId: o.id }).attempts);
}
/**
 * The running attempts whose agent is gone (IN-16, lib/trackActivity.js goneAttempts): quiet for limits.silentMin and
 * its session over. `rows` from attemptRows (read here when not given). Read only but for withLaunchedRows; an error gives an empty list, or
 * `failed` when given (AUTO-UNBLOCK-1: the pulse passes null, so a gone mark is never taken off on facts it could not read).
 */
export function findGone(queue, tasks = queue?.tasks ?? [], rows = null, { failed = [] } = {}) {
  try {
    const quietMin = L.silentMinFor(queue);
    if (!(quietMin > 0)) return [];
    const open = tasks.filter((o) => ['running', 'review'].includes(o?.status) && at().hasOpen(o.attempts));
    if (!open.length) return [];
    // The session rows (SessionEnd) are in the same log; attemptRows reads from the oldest open reservation.
    // Rows the caller read (the pulse's pulseLog) have not been through attemptRows, so a launched run's own are added.
    const list = rows ? withLaunchedRows(open, rows) : attemptRows(open);
    const now = Date.now();
    // SLEEP-GAP-1: a launched track whose heartbeat is old may only have slept with the machine.
    const awakeQuiet = (g) => require('./lib/sleepGap.js').goneAwake(g, { sleptMs: sleptIn, now, quietMs: quietMin * 60_000 });
    return require('./lib/trackActivity.js').goneAttempts({
      now,
      tasks: open,
      rows: list,
      cursor: readCursor(),
      // HN-2: each attempt's own client (find gets the attempt; sessionOf the reader transcriptsOf gave it).
      find: findTranscript,
      quietMin,
    }).filter(awakeQuiet);
  } catch {
    return failed; // error-ignored: a warning that cannot be read is no warning ([] by default)
  }
}
/**
 * Reserves the attempt for a start or a round on the task (the caller holds the lock; `rows` from attemptRows). The
 * client's adapter gives the id and the guard; a task with no client is the host's (SELF-CORE-1), as where it is started,
 * or its output would be read in another client's format. A running attempt stops the command: nothing has been written yet.
 * CLW-1: `fresh` (pick) never reuses a live reservation; `attemptFolder` (a hand-run client at pick and resume) gives
 * the attempt its own report path, <scratch>/<id>/a<N>/track-result.md (lib/logic/attempt.js reserve).
 * `work_root` on the attempt is the root its mission names: a round resumed with another scratchpad than the task's saved
 * one, or a work root with a random name, is recorded nowhere else (draft-result holds a track's --scratchpad against it).
 * `routed` on it: the owner's choice for the kind of work, or the task's own type, sent the task to this client
 * (lib/taskFields.js clientChoice). `typed`: the type's name with the client, model and effort it gave at the start. `away`:
 * the chosen clients that cannot run now (lib/routeTable.js awayNow), so the attempt is the leader's.
 */
export function reserveAttempt(o, { round = 0, head = null, scratch = null, rows = [], fresh = false, attemptFolder = false, away } = {}) {
  syncAttempts(o, rows);
  const choice = require('./lib/taskFields.js').clientChoice(o, { cfg: CONFIG, out: away });
  const adapter = cl().worker(choice.client);
  const r = at().reserve(o.attempts, {
    client: adapter.id,
    capabilities: adapter.capabilities,
    round,
    baseSha: head,
    now: new Date().toISOString(),
    scratch,
    taskId: o.id,
    ttlMin: at().reservationTtlMin(CONFIG),
    fresh,
    attemptFolder,
  });
  if (r.blocked) die(at().blockMessage(o.id, r.blocked, CLI));
  // A later round reads the client, the model and the effort of the choice here, so a changed setting moves no task that has started.
  if (r.created && (choice.by === 'route' || choice.by === 'start')) r.attempt.routed = require('./lib/routeTable.js').routedOf(o, choice, { cfg: CONFIG });
  // The same for what the task's own type gives. A pick is a new start, also of a task that has an earlier attempt.
  const typed = fresh ? require('./lib/taskTypes.js').buildOf(o, { cfg: CONFIG }) : choice.typed;
  if (typed) r.attempt.typed = typed;
  else delete r.attempt.typed;
  if (scratch) r.attempt.work_root = path.resolve(workRootFor(scratch));
  o.attempts = r.attempts;
  return r.attempt;
}
/** The fields `start` and `fill` set (under the lock): status, branch, if any, migration block, and the attempt. */
export function markStarted(queue, o, { agent = null, head = null, scratchpad = null, rows = [], away } = {}) {
  // First: a running attempt stops the start before anything on the task changes.
  reserveAttempt(o, { head, scratch: scratchpad, rows, away });
  // Past blocks that are already taken (a file, a task that is not finished, an active prompt file).
  const t = L.assignStartBlock(queue, o, takenForMigr(queue, { scratch: scratchpad, except: o.id }), MIGR);
  if (t.skipped.length) console.error(`${o.id}: skipped taken blocks (${blockList(t.skipped)})`);
  o.status = 'running';
  o.started = new Date().toISOString();
  o.briefs = require('./lib/briefs.js').stamp(o, { register: queue.projects ?? null, root: MAIN_TREE });
  // AUD-B1-3 (4): a queue start is the queue's agent. A stale picked_by (picked, delivered, set back to waiting by hand)
  // kept the task out of the slot count, the deliveries and the monitor, as resume's unpick says.
  delete o.picked_by;
  delete o.picked_at;
  o.branch = branchFor(o.id);
  o.agent = agent ?? o.agent ?? null;
  o.migr_block = t.block;
  // HEAD on baseBranch at start (--wave-base for merge-track) and the scratchpad (receive finds the report there).
  if (head) o.head_start = head;
  if (scratchpad) o.scratchpad = scratchpad;
  // The owner's own Claude setup before the track runs (lib/claudeFingerprint.js); receive compares. Only hashes.
  if (CONFIG?.claudeFingerprint !== false) {
    try {
      o.claude_fp = require('./lib/claudeFingerprint.js').fingerprint();
    } catch {
      delete o.claude_fp;
    }
  }
  recordControlFp(o);
  return o;
}
/**
 * The main tree's control files before the track runs (lib/controlFiles.js) on the task as `control_fp`; receive
 * compares. Always on (SAFETY-ALWAYS-ON-1, owner 14.12): controlFiles.fingerprint false in the config is ignored
 * (lib/alwaysOn.js). A fingerprint that cannot be made leaves no field. The gitignored ones get a copy for receive's
 * line diff (lib/controlCopy.js, never throws).
 */
export function recordControlFp(o) {
  try {
    const where = controlWhere();
    o.control_fp = require('./lib/controlFiles.js').fingerprint(where);
    require('./lib/controlCopy.js').saveCopies(o.control_fp, where, FOLDER);
  } catch {
    delete o.control_fp;
  }
  return o;
}
/** Where the main tree's control files are: the main tree, the plugin's scripts (this install) and the config file. */
export function controlWhere() {
  const root = CONFIG?.root ?? MAIN_TREE;
  return { mainTree: root, scriptsDir: HERE, configFile: require('./lib/queueConfig.js').configFile(root) };
}
/** The time log row for a start (the same for start and fill). */
export function logStart(r) {
  logTime(
    r.id,
    'start',
    `class=${r.class} weight=${L.WEIGHT[r.class]} estimate=${L.estimate(r)} migr=${r.migr_block ?? 'none'} domain=${r.domain}`,
  );
}
/**
 * The track blocks (make-mission.mjs format) for running or picked tasks, with the warning about changes outside
 * the queue. Shared by `trackFile` and `fill`.
 */
/** The owner mark for the task's current mission (lib/ownerMark.js, roadmap 0æ N4): its attempt's round. */
export function missionMark(o, round = at().current(o)?.round ?? 0) {
  return require('./lib/ownerMark.js').markFor(o.id, round, { folder: FOLDER, config: CONFIG });
}

export function makeTrackBlocks(queue, idList) {
  // Have the owned files changed outside the queue since the task was added? Then the track block gets a warning, so the track
  // reads the diff before it builds on an outdated mission.
  const notices = G.externalForTasks(
    gitRead,
    idList
      .map((id) => queue.tasks.find((x) => x.id === id))
      .filter((o) => o && (o.status === 'running' || o.status === 'picked')),
    { all: queue.tasks },
  );
  // The task's documents (its plan entry's reading sources, or its own `sources`) as READ and PRIVATE header lines
  // (roadmap 0p2 B3): make-mission.mjs puts them first in the read-first list. Looked up here, in the orchestrator,
  // because taskLinks reads private files to check them. A task without a plan or sources gets no lines.
  const links = missionLinkLines(idList.map((id) => queue.tasks.find((x) => x.id === id)).filter(Boolean));
  const blocks = idList.map((id) => {
    const o = queue.tasks.find((x) => x.id === id);
    if (!o) die(`Unknown task ${id}`);
    if (o.status !== 'running' && o.status !== 'picked')
      die(
        `${id} is not started or picked (run \`start ${id}\` or \`pick ${id} --by ...\` first)`,
      );
    // The mission files (<dataFolder>/mission/) are gitignored and only exist in the main tree; someone who has picked the
    // task often runs this from their own worktree.
    const sourcePath = missionFile(o);
    const text = sourcePath ? fs.readFileSync(sourcePath, 'utf8') : o.mission;
    const block =
      o.migr_block ??
      (MIGR.folder
        ? 'none (the track must not have migrations; if it needs them, ask the orchestrator)'
        : 'none (the project has no migration flow)');
    // The block itself (ownership, the warning, owner answer and the mission) is shared with cloud-package.
    return [
      `=====${o.id}=====`,
      `TITLE: TRACK ${o.id} (${o.title})`,
      `BLOCK: ${block}`,
      `BRANCH: ${o.branch}`,
      ...(links.get(o.id) ?? []),
      ...require('./lib/logic/conflicts.js').parkedDiffNotes(o, queue.tasks),
      '',
      L.trackBlock(o, queue, { text, warning: notices.get(o.id)?.warning ?? null, mark: missionMark(o) }),
    ].join('\n');
  });
  const withWarning = [...notices].filter(([, v]) => v.warning).map(([id]) => id);
  return { blocks, withWarning };
}
/**
 * The measurement at `set done` and `cost measure`: the cost, the findings (the reviewers' FINDINGS lines, or --findings) and
 * the RESULT line (when it was not saved by `receive`; --result overrides).
 */
export function measureTask(o) {
  const agents = taskAgents(o);
  // CLW-4: a task run in a client that reports no token use has no cost here (lib/costMeasures.js usageNotMeasured).
  // The agents found are not its run, so their sum would be a false $0: the cost is null, and saveMeasurement removes
  // an older stored one. The findings and the RESULT line are still read.
  const notMeasured = require('./lib/costMeasures.js').usageNotMeasured(o);
  const cost = notMeasured ? null : measureCost(agents);
  if (cost) attachPhases(o, cost, agents);
  const findingsFlag = values('--findings');
  const findings = findingsFlag.length
    ? L.batchFindings(findingsFlag.map((f) => L.parseFindings(f)))
    : L.batchFindings(
        [
          ...agents.filter((x) => L.REVIEWER_TYPES.includes(x.type) && x.text).map((x) => ({ type: x.type, text: answerOf(x) })),
          ...fileAnswers(o),
        ].map((x) => L.parseFindings(x.text, { reviewer: x.type })),
      );
  const resultText = val('--result') ?? (o.result ? null : lastTrackReply(agents));
  // VER-1: the rules stamp of every agent type that ran on the task (the reviewers too), saved by saveMeasurement.
  const rules = rulesFor(agents.map((a) => ({ type: a.type, model: a.row?.model ?? null })));
  return { cost, notMeasured, findings, result: resultText ? L.parseResult(resultText) : null, rules };
}
// ---- VER-1: the rules stamp (lib/rulesStamp.js): plugin version, mission and agent file blob ids, model ----
/** The plugin that runs (this install's root) and the project whose mission template copy the tracks got. */
function rulesWhere() {
  return { pluginRoot: path.resolve(HERE, '..', '..'), main: CONFIG?.root ?? MAIN_TREE };
}
/** The stamp for these agents ({ type, model } each), or null. Never throws: the stamp is a record, not a check. */
export function rulesFor(agents) {
  try {
    return require('./lib/rulesStamp.js').collect({ ...rulesWhere(), agents });
  } catch {
    return null; // error-ignored: the stamp is a record only
  }
}
/**
 * The stamp at `receive`: the agents the time log ties to the task (its track, and the reviewers of an earlier round).
 * Read before the queue lock (receiveRecord), applied inside it with applyRules. Null on any error.
 */
export function receiveRules(o) {
  try {
    const from = o.started ?? o.picked_at ?? o.added_at ?? null;
    const { secure } = L.agentsForTask(readTimeLog({ from }), o.id, { from });
    return rulesFor(secure.map((a) => ({ type: a.type, model: a.row?.model ?? null })));
  } catch {
    return null; // error-ignored: the stamp is a record only
  }
}
/**
 * Puts the stamp on the task (the caller holds the lock). `prefer: 'next'` at receive (the newer stamp wins), `'prev'`
 * at set done (what receive stamped stays, the reviewers are added); lib/rulesStamp.js merge.
 */
export function applyRules(o, rules, { prefer = 'next' } = {}) {
  if (!o || !rules) return o;
  o.rules = require('./lib/rulesStamp.js').merge(o.rules ?? null, rules, { prefer });
  return o;
}
/**
 * The reviewers' FINDINGS lines for the task (the last answer in each reviewer transcript), for `--findings` when `merge`
 * calls `set done`. Empty list when no reviewer has a FINDINGS line (the field is then left out, without error).
 * A report with FINDING lines (lib/findingLine.js) is handed on as one counts line built from the lines, with the
 * deferrable codes keyed by the reviewer (`reviewer-security:L1`), since the flag carries one line per report and
 * the reviewer's own counts line has no deferrable= any more.
 * CLW-3: a reviewer run by hand in another client answers in a file (reviewFiles); its report joins the transcripts'.
 */
export function reviewerFindingsLines(o) {
  return [
    ...taskAgents(o)
      .filter((x) => L.REVIEWER_TYPES.includes(x.type) && x.text)
      .map((x) => ({ type: x.type, r: L.reportFindings(answerOf(x)) })),
    ...fileAnswers(o).map((x) => ({ type: x.type, r: L.reportFindings(x.text) })),
  ]
    .filter((x) => x.r)
    .map(({ type, r }) =>
      r.lines
        ? `FINDINGS H=${r.counts.H} M=${r.counts.M} L=${r.counts.L} deferrable=${r.deferrable.map((c) => `${type}:${c}`).join(',') || '-'}`
        : r.line,
    );
}
// ---- CLW-3: reviewer reports from files (lib/reviewItems.js fileReportsOf, plan AG B5.2) ----
/** A report is a few KB; a bigger file in the review folder is not read as one. */
const FILE_REPORT_MAX_BYTES = 1024 * 1024;
const RIx = () => require('./lib/reviewItems.js');
/**
 * The task's review folder, or null: receive's rev-<id> (the task's review_package, cli/merge/receive.mjs), else
 * rev-<id> under a scratchpad root (as resume finds it, cli/run.mjs). receive makes it again each round, so a file
 * report there is of the latest receive; merge and resume (which registers the items first) read it before the next one.
 */
export function reviewFolderOf(o) {
  for (const p of [o?.review_package, ...trackRoots(o).map((r) => path.join(r, `rev-${o?.id}`))]) {
    try {
      if (typeof p === 'string' && p && fs.statSync(p).isDirectory()) return p;
    } catch {
      /* not there: the next place */
    }
  }
  return null;
}
/**
 * The clients whose reviewer may answer in a file: the registered ones the host does not start as its own agents (run
 * by hand: Codex, Antigravity). A Claude reviewer's report comes from its transcript only, so a file never stands in
 * for it. Empty when the registry cannot be read (no file report then).
 * REVIEW-GATE-HOLES-1 (audit 18.12 #6): runsAsAgent is false when the host cannot be read (an unknown or non-host
 * RAVENSEAT_HOST or recorded host), which made every client, Claude too, a file client. The host is checked first, and
 * one that throws gives no file clients (fail closed).
 */
export function fileReportClients(registry = null) {
  try {
    const C = registry ?? cl();
    const h = C.host(C.currentHost()).id;
    return C.clientIds().filter((id) => !C.execution(id).agentOf.includes(h));
  } catch {
    return []; // error-ignored: no file reports is the transcripts-only reading of before
  }
}
/**
 * The file reports in the task's review folder: { name, type, client, text, time } per review-<type>-<client>.md
 * (lib/reviewItems.js fileReportName), time the file's last write. Plain files only (a link is not followed), at most
 * FILE_REPORT_MAX_BYTES each. Never throws: a file that cannot be read is no report.
 * REVIEW-COUNT-1: `running: true` on a first answer whose reviewer is still writing it again (lib/reviewerStart.js
 * runningReports). Asked before the files are read, so an answer read as final is never the first one.
 */
export function reviewFiles(o, { clients = fileReportClients() } = {}) {
  const dir = reviewFolderOf(o);
  if (!dir) return [];
  let running = new Set();
  try {
    running = require('./lib/reviewerStart.js').runningReports(dir);
  } catch {
    /* error-ignored: the state of the reviewers cannot be read, so every report is read as final */
  }
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names.sort()) {
    const n = RIx().fileReportName(name, clients);
    if (!n) continue;
    const file = path.join(dir, name);
    try {
      const st = fs.lstatSync(file);
      if (!st.isFile() || st.size > FILE_REPORT_MAX_BYTES) continue;
      out.push({ name, ...n, text: fs.readFileSync(file, 'utf8'), time: st.mtime.toISOString(), ...(running.has(name) ? { running: true } : {}) });
    } catch {
      /* gone or unreadable since the listing: no report */
    }
  }
  return out;
}
/** The known reviewers' answers in file reports, { type, text } each, as the transcript readers above take them. */
function fileAnswers(o) {
  return reviewFiles(o)
    .filter((f) => !f.running && L.REVIEWER_TYPES.includes(f.type))
    .map((f) => ({ type: f.type, text: f.text }));
}
/**
 * Every reviewer report of the task for the merge gate and the review items (lib/reviewItems.js): one per reviewer
 * transcript (reportsOf) plus one per file report (fileReportsOf). cli/reviewItem.mjs reviewReports is this.
 */
export function reviewReportsFor(o) {
  const RI = RIx();
  return [
    ...RI.reportsOf(taskAgents(o), o.review_reviewers, L),
    ...RI.fileReportsOf(reviewFiles(o), o.review_reviewers, L, { clients: fileReportClients() }),
  ];
}
/**
 * Splits the cost into build, review and fix round (lib/costMeasures.js costPhases, the rule is documented there):
 * cost.phases, and per agent `phase` (and `fix_usd` for the part after the receive). Fail open: a measurement
 * without the split is still a measurement.
 */
function attachPhases(o, cost, agents) {
  try {
    const C = require('./lib/costMeasures.js');
    const track = new Map(agents.map((a) => [a.agent, a.row?.track ?? null]));
    const from = o.started ?? o.picked_at ?? o.added_at ?? null;
    const { phases, perAgent } = C.costPhases({
      taskId: o.id,
      agents: cost.agents.map((a) => ({ ...a, track: track.get(a.agent) ?? null })),
      resumed: o.resumed,
      tReceive: o.t_receive ?? null,
      // Only needed for the SendMessage split, so read once and only when there was a receive.
      rows: o.t_receive || (o.resumed ?? []).some((r) => r?.mode === 'continue') ? readTimeLog({ from }) : [],
      isReviewer: (t) => L.REVIEWER_TYPES.includes(t),
    });
    cost.phases = phases;
    for (const a of cost.agents) if (perAgent[a.agent]) Object.assign(a, perAgent[a.agent]);
  } catch {
    // error-ignored: the split is measurement only
  }
}
/**
 * The WARN lines for `set <id> done` (lib/costMeasures.js): an agent of the task whose output or thinking per turn is
 * over 2x its type's median over the last 14 days (the task's own agents left out of the baseline). Measurement only:
 * never throws, never stops the command.
 */
export function turnWarningLines(o) {
  try {
    const C = require('./lib/costMeasures.js');
    const agents = o.cost?.agents ?? [];
    if (!agents.length) return [];
    const from = Date.now() - C.BASELINE_DAYS * 86_400_000;
    const exclude = new Set(agents.map((a) => a.agent));
    const baseline = C.turnBaseline(C.agentTurnStats(readTimeLog({ from }), { from, exclude, types: C.agentTypesFromQueue(read()) }));
    const bare = require('./lib/projectRoot.js').bareAgentType;
    const items = agents.map((a) => ({
      agent: a.agent,
      type: bare(a.type) ?? 'unknown',
      output_per_turn: a.output_per_turn ?? null,
      thinking_per_turn: a.thinking_per_turn ?? null,
      version: a.cc_version ?? null,
    }));
    return C.turnWarningLines(C.turnWarnings(items, baseline));
  } catch {
    return []; // error-ignored: the warning is measurement only
  }
}
export function saveMeasurement(o, m) {
  // A cost that is not measured (CLW-4) is left out, never stored as $0; an older stored one is removed.
  if (m.cost) o.cost = m.cost;
  else delete o.cost;
  if (m.findings) o.findings = m.findings;
  if (m.result) o.result = m.result;
  if (m.rules) applyRules(o, m.rules, { prefer: 'prev' });
}
/**
 * "Cost X: $12.3 (3 agent(s), 25.1 mill. tokens, 140 turns) · findings H=0 M=1 L=2 (1 report(s))"; for a task whose
 * client reports no token use "Cost X: not measured (client codex reports no token use) · ..." (CLW-4), or with the
 * tokens its attempts recorded and still no $ (CLIENT-USAGE-COST-1).
 */
export function measurementLine(o) {
  const C = require('./lib/costMeasures.js');
  const client = C.usageNotMeasured(o);
  const k = client ? null : o.cost;
  const head = k
    ? `Cost ${o.id}: $${k.usd} (${k.agents.length} agent(s), ${(k.tokens.sum / 1e6).toFixed(1)} mill. tokens, ${k.turns} turns)`
    : `Cost ${o.id}: ${client ? C.notMeasuredText(client, C.recordedUsage(o)) : C.NOT_MEASURED}`;
  return (
    head +
    (o.findings
      ? ` · findings H=${o.findings.H} M=${o.findings.M} L=${o.findings.L} (${o.findings.reports} report(s))`
      : ' · no FINDINGS line found') +
    (o.result ? ` · RESULT ${o.result.status ?? '?'}` : '') +
    (k ? C.phaseText(k.phases) : '')
  );
}
/** "7d", "24h", "90m" or a date/ISO time -> ISO time; null when nothing is given. */
export function sinceTime(s) {
  if (!s) return null;
  const m = String(s).match(/^(\d+)\s*([dhm])$/i);
  if (m) {
    const ms = { d: 86_400_000, h: 3_600_000, m: 60_000 }[m[2].toLowerCase()];
    return new Date(Date.now() - Number(m[1]) * ms).toISOString();
  }
  const t = Date.parse(s);
  if (Number.isNaN(t)) die(`Unknown time "${s}" (use e.g. 7d, 24h or 2026-10-01).`);
  return new Date(t).toISOString();
}
