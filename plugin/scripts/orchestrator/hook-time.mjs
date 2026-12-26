#!/usr/bin/env node
// =============================================================
// hook-time.mjs: automatic time log for agents. See docs/orchestration.md.
//
// Called by Claude Code hooks in .claude/settings.json (SubagentStart and SubagentStop). Reads hook JSON from stdin and
// writes one line to the time log (config().timeLog in mainTree, default scripts/.queue/times.jsonl; QUEUE_TIME_LOG
// overrides) in the log-time.mjs format:
//   start:  { time, wave, track, event: "start", agent_id, agent_type, client } (HN-8: client is the hook's adapter id;
//           an older row without it reads as the legacy client, lib/clients/index.js source())
//   done: { ..., event: "done", cumulative: true, duration_s, active_s, idle_gaps, toolCall, modelTurns, model,
//             byModel { <model>: { turns, tokens, cost_usd } }, tools { <name>: { calls, errors } },
//             api_errors { rate_limit, overloaded, other }, cache_expiry, cache_expiry_usd (the extra cost of the
//             turns that came after an expiry: their cache write minus the read it replaced),
//             cost_usd, tokens { input, output, cache_read, cache_written, cache_written_5m, cache_written_1h },
//             context {...}, first_change_s, call_for_first_change, remark,
//             thinking_tokens (null when the transcript reports none: unknown, not 0), thinking_turns,
//             output_split { thinking, text, tool_args } (estimated, timeCost.analyzeTranscript),
//             cache_read_after_5m (the reads of turns more than 5 min after the previous one), cc_version }
// COST-ORCH-1: after the row, one step of the PARENT session's usage from its own transcript (transcript_path), into
// <dataFolder>/session-usage.json (lib/eventRows.js updateSessionUsage); the session rows take their token columns from it.
//   (killed: true marks a done row ravenseat wrote itself for an agent that never stopped normally: cli/tracks.mjs.)
// The numbers for "done" are computed from the agent's transcript (agent_transcript_path) in lib/timeCost.js.
//
// ALL AGENT_TYPES: the script logs any agent type it is called for (track, reviewer, general-purpose ...); agent_type
// is in the row. Which types are actually logged is controlled by `matcher` in .claude/settings.json (`"*"` or no
// matcher for all types).
//
// CUMULATIVE ROWS: an agent that is resumed (SendMessage) stops several times and gets a "done" row per stop, each
// with the WHOLE transcript. The rows must therefore never be summed raw: use `log-time.mjs --show/--cost`, which
// deduplicates per agent_id (lib/timeCost.js).
//
// Wave: first line in <dataFolder>/wave-active (the orchestrator can write a wave id there at wave start; the file is
// gitignored together with the data folder). If it is missing, the wave is "unknown".
// Track: taken from the mission in the transcript (`prompt-<ID>.md`, the reviewer's `rev-<ID>\reviewer-<type>.md` or
// "track <ID>"); otherwise the agent id. The start row gets the task id when the transcript already has the mission; then
// the first reviewer start gives `t_review` in the task (queue.mjs merge, timeCost.firstReviewStart).
//
// RECEIVE-STOP-1: on SubagentStop of a queue track with a DONE report (autonomy.transitions safe or full) the hook also
// starts the pulse's auto-receive step in a detached child (`--auto-receive <id>`); see autoReceiveFromStop below.
// Tested in tests/orchestrator/lib/__tests__/hookTimeAutoReceive.test.ts.
//
// FIXCAP-EARLY-1: on SubagentStop of a reviewer the hook starts a detached child (`--ask-cap <id>`) that registers the
// owner question the next fix round needs; see capQuestionFromStop below. Tested in tests/orchestrator/lib/__tests__/
// fixcapEarly.test.ts and tests/orchestrator/__tests__/reviewItemsFlow.test.ts.
//
// REPORT-JOIN-1: on SubagentStart of a track agent that continues for a fix round, its own task is set running in
// queue.json (continuedTrackRunning below; lib/reportJoin.js). The one queue write here: under the queue lock, waited for
// at most 1 s, and only on a certain match. Tested in tests/orchestrator/lib/__tests__/reportJoin.test.ts.
//
// The hook must NEVER block or delay the agent: everything is wrapped in try/catch, it always exits with exit 0
// (exit 2 would stop the agent), and a guard exits after 20 s regardless.
// =============================================================

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
/**
 * True when this file is the process's entry (the hook, or `node hook-time.mjs ...`), false when a test imports it for
 * its exported functions (RECEIVE-STOP-1): an import must never read stdin or exit the importing process.
 */
const IS_ENTRY = (() => {
  try {
    const norm = (p) => {
      const r = fs.realpathSync(path.resolve(p));
      return process.platform === 'win32' ? r.toLowerCase() : r;
    };
    return Boolean(process.argv[1]) && norm(process.argv[1]) === norm(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
// Not a queue project (no queue.config.json): do nothing. A plugin's hooks run in every project the user opens.
if (IS_ENTRY && !require('./lib/projectRoot.js').queueActive()) process.exit(0);
const T = require('./lib/timeCost.js');
// The time log's monthly rotation and the reading across its archives (owner decision B5).
const TA = require('./lib/timeLogArchive.js');
const { config, dataFolder, timeLog } = require('./lib/queueConfig.js');

if (IS_ENTRY) {
  // A detached child (--auto-receive, RECEIVE-STOP-1; --ask-cap, FIXCAP-EARLY-1) gets more time: it reads the queue and
  // git or the transcripts.
  const child = ['--auto-receive', '--ask-cap'].some((f) => process.argv.includes(f));
  const guard = setTimeout(() => process.exit(0), child ? 120000 : 20000);
  guard.unref();
}

const MAX_TRANSCRIPT = 300 * 1024 * 1024; // skips statistics for huge transcripts

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    const done = () => resolve(data);
    const t = setTimeout(done, 5000);
    t.unref();
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d) => (data += d));
    process.stdin.on('end', () => {
      clearTimeout(t);
      done();
    });
    process.stdin.on('error', done);
  });
}

/** The idle threshold for active time: fixed at 5 minutes (lib/timeCost.js IDLE_GAP_MIN; metrics.idleGapMin is retired). */
const idleGapMin = () => T.IDLE_GAP_MIN;

/**
 * Computes usage from a transcript (JSONL text or an iterable of its lines). The logic lives in lib/timeCost.js (tested).
 * The hook passes the file as a stream (readLines, TM-1): a whole read of a 25 MB transcript on every SubagentStop was
 * the memory spike in the review of 2026-12-10, section 6.2.
 * HOST-AUDIT-FIX-1: always with the hook's own client. Without one the reader is the host's, so under RAVENSEAT_HOST=codex
 * the done row lost its track and cost.
 */
export const analyser = (text) => T.analyzeTranscript(text, { idleGapMin: idleGapMin(), outputSplit: true, client: ownClient() });
/** The id of the client whose hook this is (the adapter main reads the payload with). */
const ownClient = () => require('./lib/clients/index.js').clientFor().id;
/** The transcript file as a stream of lines (lib/clients/claude/transcript.js readLines, through the adapter). */
const linesOf = (file) => require('./lib/clients/index.js').clientFor().transcripts.readLines(file);

// ---- RECEIVE-STOP-1: auto-receive from SubagentStop ----------------------------------------------------------------
// Why: a track's end wakes the orchestrator before the next pulse, so it ran `ravenseat receive` by hand (a main-session
// turn per delivery). Now, when the stopping agent is a queue track whose track-result.md has a RESULT line with
// status=DONE and autonomy.transitions is safe or full, this hook starts the pulse's own auto-receive step detached
// (cli/pulse/act.mjs autoReceiveStep: its auto-transitions.lock, its once-memory in auto-transitions.json, its
// receiveDoubt checks and its wait-mode receive run), never inline: the hook returns at once. A held receive lock (a
// pulse in its auto steps), a receive that runs or is claimed for the task (a hand receive), a held task, a PARTIAL or
// RED report, a non-track agent or autonomy off start nothing. The decision is logged as autonomy step `receive` with
// session `subagent-stop` (lib/autonomyLog.js keeps no other source field).

/** The session name the stop-started auto-receive's decisions are logged under (the source). */
export const RECEIVE_SOURCE = 'subagent-stop';

/**
 * HN-8: the base time log row for one SubagentStart or SubagentStop, in the shared shape (lib/logic/attempt.js agentRow):
 * `client` is the id of the adapter whose hook this is, so the gone reader compares this agent id only with ids of the
 * same client. The track is the mission's label, else the agent id's first 12 characters.
 * @param {{ client: string, input: { agent?: { id?: string|null, type?: string|null } }, event: 'start'|'done',
 *   wave: string, track?: string|null, time?: string }} o
 */
export function hookRow({ client, input, event, wave, track = null, time = new Date().toISOString() }) {
  return require('./lib/logic/attempt.js').agentRow({
    client,
    agentId: input?.agent?.id ?? null,
    // bare name: "ravenseat:track" is logged as "track"
    agentType: require('./lib/projectRoot.js').bareAgentType(input?.agent?.type) ?? null,
    event,
    time,
    wave,
    track,
  });
}
/** lib/autonomy.js LOCK_FILE (not exported there): the lock autoReceiveStep takes. */
const AUTO_LOCK_FILE = 'auto-transitions.lock';

/**
 * Whether a SubagentStop may start the detached auto-receive. Pure.
 * @param {{ agentType?: string|null, trackId?: string|null, task?: object|null, reportText?: string|null,
 *   mode?: string|null, lockHeld?: boolean, receiving?: Iterable<string>, held?: boolean }} f
 * @returns {{ start: boolean, reason: string|null }}
 */
export function stopReceiveDecision(f = {}) {
  const no = (reason) => ({ start: false, reason });
  const types = require('./lib/contextGuard.js').TRACK_AGENT_TYPES;
  if (!f.agentType || !types.has(f.agentType)) return no('not a track agent');
  if (f.mode !== 'safe' && f.mode !== 'full') return no(`autonomy.transitions ${f.mode || 'off'}`);
  if (!f.trackId || !f.task || f.task.id !== f.trackId) return no('no queue task for this agent');
  if (!['running', 'review'].includes(f.task.status)) return no(`the task is ${f.task.status ?? 'without a status'}`);
  if (f.held) return no('the task is held');
  const r = require('./lib/logic/results.js').parseResult(f.reportText ?? '');
  if (!r) return no('no RESULT line in track-result.md');
  if (r.status !== 'DONE') return no(`status=${r.status ?? 'missing'}`);
  // A RED report (or no gate word) is never received by itself: the same set as lib/autonomy.js GATES_OK.
  if (!['TARGETED', 'OK'].includes(String(r.gates ?? '').toUpperCase())) return no(`gates=${r.gates ?? 'missing'}`);
  if (f.lockHeld) return no('the receive lock is held (a pulse runs its automatic steps)');
  if (new Set(f.receiving ?? []).has(f.trackId)) return no('a receive runs or is claimed for it already');
  return { start: true, reason: null };
}

/** True while <folder>/auto-transitions.lock exists and is younger than lib/autonomy.js LOCK_STALE_MS. */
export function receiveLockHeld(folder, { now = Date.now(), staleMs = require('./lib/autonomy.js').LOCK_STALE_MS } = {}) {
  try {
    return now - fs.statSync(path.join(folder, AUTO_LOCK_FILE)).mtimeMs < staleMs;
  } catch (e) {
    return e?.code !== 'ENOENT'; // fail closed: a lock that cannot be read counts as held
  }
}

/**
 * The detached child's arguments after node (cicd-RV95 L3): this script, --auto-receive <id> and, when known,
 * --scratchpad <root>. Pure; autoReceiveIdOf reads them back.
 */
export function autoReceiveArgs({ id, scratchpad = null, script = fileURLToPath(import.meta.url) } = {}) {
  return [script, '--auto-receive', String(id), ...(scratchpad ? ['--scratchpad', scratchpad] : [])];
}

/** The task id the child runs for (the word after --auto-receive), or null when the argument is absent. Pure. */
export function autoReceiveIdOf(argv = process.argv) {
  const i = argv.indexOf('--auto-receive');
  if (i < 0) return null;
  const id = argv[i + 1];
  return typeof id === 'string' && id && !id.startsWith('--') ? id : '';
}

/**
 * Starts the detached `--auto-receive <id>` child (AUTORECEIVE-CWD-1). Its output and any start error go to one log
 * file in the runs folder. A spawn error (thrown at once or emitted later as 'error') is one line in that log, never a
 * throw into the hook. Returns the log path. `spawnFn` is a test double's seam.
 * @param {{ id: string, scratchpad?: string|null, cwd: string }} what
 * @param {{ runs: string, spawnFn?: Function, now?: number }} o
 */
export function startAutoReceive({ id, scratchpad = null, cwd }, o) {
  return startChild({ name: `auto-receive ${id}`, file: `stop-receive-${id}`, args: autoReceiveArgs({ id, scratchpad }), cwd }, o);
}

/** The one detached start of this hook's children: `name` leads an error line, `file` the log's name in the runs folder. */
function startChild({ name, file, args, cwd }, { runs, spawnFn = spawn, now = Date.now() }) {
  fs.mkdirSync(runs, { recursive: true });
  const logPath = path.join(runs, `${file}-${now}.log`);
  const note = (e) => {
    try {
      fs.appendFileSync(logPath, `${name}: spawn error in ${cwd}: ${String(e?.message ?? e).split('\n')[0]}\n`);
    } catch {
      // error-ignored: the log line is the only report; a hook must never stop on it
    }
  };
  const log = fs.openSync(logPath, 'a');
  try {
    const HW = require('./lib/hideWindows.cjs');
    const child = spawnFn(process.execPath, args, HW.hiddenStart({ cwd, detached: true, stdio: ['ignore', log, log], env: process.env, windowsHide: true }));
    child?.on?.('error', note);
    child?.unref?.();
  } catch (e) {
    note(e);
  } finally {
    fs.closeSync(log);
  }
  return logPath;
}

/** The real facts and the detached start; a test passes its own. Exported for the test of `report`. */
export function stopReceiveDeps() {
  return {
    // AUTORECEIVE-CWD-1: the child runs in the main checkout. From a track worktree the pulse's receive step returns
    // early (act.mjs fromTrackWorktree), so a SubagentStop whose cwd is a worktree would receive nothing.
    main: () => require('./lib/projectRoot.js').roots().main,
    mode: () => require('./lib/autonomy.js').modeOf(config()),
    queue: () => require('./lib/hookQueueRead.js').queueOf(dataFolder()),
    // SCRATCH-OUT-TEMP: a task in the default scratchpad has its result in the temp work root until it is copied.
    report: (task) => {
      const SCR = require('./lib/scratchRoots.js');
      const at = { folder: dataFolder(), gitRoot: process.env.QUEUE_GIT ?? config().root };
      const roots = SCR.withWorkRoot([task.scratchpad, process.env.QUEUE_SCRATCHPAD], at);
      const { report } = require('./lib/logic/resume.js').findTrackReport(task.id, roots);
      // The receive gets the scratchpad itself (--scratchpad is the folder's parent), never the work root.
      const work = SCR.tempRunFolder({ ...at, make: false });
      return report && { ...report, folder: SCR.moved(report.folder, work, SCR.defaultScratch(at.folder)) ?? report.folder };
    },
    lockHeld: () => receiveLockHeld(dataFolder()),
    receiving: () => require('./lib/stuckSweep.js').receiveClaimIds(dataFolder()),
    held: (task) => Boolean(require('./lib/logic/base.js').holdOf(task)),
    start(what) {
      startAutoReceive(what, { runs: require('./lib/waitMode.js').runsFolder(dataFolder()) });
    },
  };
}

/**
 * The SubagentStop step: decides from cheap reads and, when it may, starts ONE detached child (`--auto-receive <id>`)
 * that runs autoReceiveStep. Returns the decision (with `started`). Never throws.
 * @param {{ agent: { type?: string|null }, cwd?: string|null }} input the hook payload (core names)
 * @param {{ trackId?: string|null, deps?: object }} o
 */
export function autoReceiveFromStop(input, { trackId = null, deps = null } = {}) {
  try {
    const d = deps ?? stopReceiveDeps();
    const agentType = require('./lib/projectRoot.js').bareAgentType(input?.agent?.type) ?? null;
    const base = { agentType, trackId, mode: d.mode() };
    // The cheap refusals first (agent type, autonomy, a track id): no queue or report read for a reviewer or with
    // autonomy off. The placeholder task and report only let those three checks speak.
    const first = stopReceiveDecision({ ...base, task: { id: trackId, status: 'running' }, reportText: 'RESULT status=DONE gates=OK' });
    if (!first.start) return { ...first, started: false };
    // rounds: a fix round's transcript names "X-r2"; the task is X.
    const task = require('./lib/hookQueueRead.js').taskOf(d.queue(), trackId, { rounds: true });
    const id = task?.id ?? trackId;
    const report = task ? d.report(task) : null;
    const verdict = stopReceiveDecision({
      ...base,
      trackId: id,
      task,
      reportText: report?.text ?? null,
      held: task ? d.held(task) : false,
      lockHeld: d.lockHeld(),
      receiving: d.receiving(),
    });
    if (!verdict.start) return { ...verdict, started: false };
    // The main checkout, never the hook's cwd (a track worktree there makes the child's receive step a no-op).
    let main = null;
    try {
      main = d.main?.() || null;
    } catch {
      main = null; // error-ignored: no main tree resolved; the hook's cwd is the last resort
    }
    d.start({ id, scratchpad: report?.folder ? path.dirname(report.folder) : null, cwd: main || input?.cwd || process.cwd() });
    return { ...verdict, started: true };
  } catch (e) {
    return { start: false, reason: `error: ${String(e?.message ?? e).split('\n')[0]}`, started: false };
  }
}

/**
 * The detached child (`node hook-time.mjs --auto-receive <id> [--scratchpad <root>]`): the pulse's own auto-receive
 * step for this one delivery (held tasks left out, as the pulse does), then its decisions into the autonomy log.
 */
async function autoReceiveChild(id) {
  const ctx = await import('./cli/context.mjs');
  const { findDeliveries } = await import('./cli/tracks.mjs');
  const act = await import('./cli/pulse/act.mjs');
  const queue = ctx.read();
  const B = require('./lib/logic/base.js');
  const seen = { ...queue, tasks: (queue.tasks ?? []).filter((o) => o.id === id && !B.holdOf(o)) };
  const found = findDeliveries(seen).filter((x) => x.id === id);
  const scratch = ctx.val('--scratchpad') ? path.resolve(ctx.val('--scratchpad')) : '<scratchpad>';
  const r = act.autoReceiveStep(seen, { found, scratch });
  for (const l of r.lines) console.log(l);
  for (const l of act.autonomyLogLines({ session: RECEIVE_SOURCE })) console.log(l);
}

// ---- FIXCAP-EARLY-1: the fix round question from the last reviewer's SubagentStop -----------------------------------
// Why: the queue asked "another fix round?" only at `ravenseat resume`, after the orchestrator had asked the owner in the
// chat, and an answer older than its question is refused, so the owner answered twice (FR-203). The last reviewer's stop
// is the first moment the queue can know. The hook starts one detached child, which reads the reports and registers the
// question (cli/reviewItem.mjs askCapEarly) or does nothing. No answer is given and no round is started here.

/** The flag and the log name of the detached child. */
const ASK_CAP = '--ask-cap';

/** Starts the detached `--ask-cap <id>` child, as startAutoReceive does. Returns the log path. */
export function startCapCheck({ id, cwd }, o) {
  return startChild({ name: `cap check ${id}`, file: `cap-check-${id}`, args: [fileURLToPath(import.meta.url), ASK_CAP, String(id)], cwd }, o);
}

/**
 * The SubagentStop step for a reviewer: one child when its task is in review and receive chose this reviewer type. Which
 * reviewer is the last one is the child's to find out, from the reports themselves. Never throws.
 * @param {{ agent: { type?: string|null }, cwd?: string|null }} input the hook payload (core names)
 * @param {{ trackId?: string|null, deps?: object }} o
 * @returns {{ started: boolean, reason: string|null }}
 */
export function capQuestionFromStop(input, { trackId = null, deps = null } = {}) {
  const no = (reason) => ({ started: false, reason });
  try {
    const type = require('./lib/projectRoot.js').bareAgentType(input?.agent?.type) ?? null;
    // A cheap refusal first: every agent stops through here, and only a reviewer of a task needs the queue read.
    if (!trackId || !type || T.isBuildAgent(type)) return no('not a reviewer of a task');
    const d = deps ?? {
      ...stopReceiveDeps(),
      startCheck: (what) => startCapCheck(what, { runs: require('./lib/waitMode.js').runsFolder(dataFolder()) }),
    };
    const task = require('./lib/hookQueueRead.js').taskOf(d.queue(), trackId, { rounds: true });
    if (task?.status !== 'review') return no('no task in review for this agent');
    if (!Array.isArray(task.review_reviewers) || !task.review_reviewers.includes(type)) return no('receive did not choose this reviewer');
    d.startCheck({ id: task.id, cwd: d.main() });
    return { started: true, reason: null };
  } catch (e) {
    return no(`error: ${String(e?.message ?? e).split('\n')[0]}`);
  }
}

/** The detached child (`node hook-time.mjs --ask-cap <id>`): registers the question when the round needs the owner. */
async function capCheckChild(id) {
  const { askCapEarly } = await import('./cli/reviewItem.mjs');
  const qid = askCapEarly(id);
  console.log(qid ? `${id}: ${qid} is registered; the owner's answer is needed before the next fix round.` : `${id}: no fix round question now.`);
}

/**
 * REPORT-JOIN-1, the SubagentStart step: a track agent whose id is saved on exactly one task with an open fix round has
 * that task set running (lib/reportJoin.js setContinuedRunning: under the queue lock, waited for 1 s at most). Any other
 * agent, an uncertain match or a locked queue changes nothing. Returns the task id or null. Never throws.
 */
export function continuedTrackRunning(input, { folder = dataFolder(), lockWaitMs } = {}) {
  try {
    const type = require('./lib/projectRoot.js').bareAgentType(input?.agent?.type);
    if (!input?.agent?.id || !T.isBuildAgent(type)) return null;
    return require('./lib/reportJoin.js').setContinuedRunning({ folder, agentId: input.agent.id, config: config(), lockWaitMs });
  } catch {
    return null; // error-ignored: the agent starts either way
  }
}

async function main() {
  const childId = autoReceiveIdOf(process.argv);
  if (childId !== null) {
    // An --auto-receive with no id receives nothing (an empty id matches no task).
    if (childId) await autoReceiveChild(childId);
    return;
  }
  const ask = process.argv.indexOf(ASK_CAP);
  if (ask >= 0) {
    if (process.argv[ask + 1]) await capCheckChild(process.argv[ask + 1]);
    return;
  }
  // Manual analysis of a transcript (for checking): node hook-time.mjs --analyser <file>. It prints analyzeTranscript's
  // default fields (the same as every other reader); the done row adds output_split and cache_read_after_5m.
  const i = process.argv.indexOf('--analyser');
  if (i >= 0) {
    console.log(JSON.stringify(T.analyzeTranscript(linesOf(process.argv[i + 1]), { idleGapMin: idleGapMin(), client: ownClient() }), null, 1));
    return;
  }
  // The payload in the core's names (lib/clients/claude/hookInput.js, through the adapter).
  const adapter = require('./lib/clients/index.js').clientFor();
  const input = adapter.hooks.read(JSON.parse((await readStdin()) || '{}'));
  const event = input.event === 'SubagentStart' ? 'start' : input.event === 'SubagentStop' ? 'done' : null;
  if (!event) return;
  // QUEUE_TIME_LOG overrides the log file (tests), as in log-time.mjs and queue.mjs (timeLog() reads it).
  const log = timeLog();
  fs.mkdirSync(path.dirname(log), { recursive: true });
  let wave = 'unknown';
  try {
    wave =
      fs
        .readFileSync(path.join(dataFolder(), 'wave-active'), 'utf8')
        .split(/\r?\n/)[0]
        .trim() || wave;
  } catch {
    // no active wave set
  }
  // On "done": use the wave the agent STARTED in (from the start row with the same agent_id). With a continuous queue
  // wave-active may have changed while the agent ran, and then the done row would end up in the wrong wave.
  // First the sidecar index of start rows (lib/store/logBackend.js AGENT_STARTS, times.jsonl.starts.idx), which reads
  // only the rows since its last call; with no entry there (or an index that cannot be read) the backward scan below.
  let indexed = null;
  if (event === 'done' && input.agent.id) {
    try {
      const LB = require('./lib/store/logBackend.js');
      indexed = LB.byId(log, LB.AGENT_STARTS, input.agent.id)?.wave ?? null;
    } catch {
      indexed = null;
    }
    if (indexed) wave = indexed;
  }
  if (event === 'done' && input.agent.id && !indexed) {
    try {
      // The last week is enough: an agent's start row is never older than that (the archives before it are skipped).
      const rows = TA.readText(log, { from: Date.now() - 7 * 86_400_000 }).split('\n');
      for (let i = rows.length - 1; i >= 0; i--) {
        if (!rows[i].includes(input.agent.id)) continue;
        const r = JSON.parse(rows[i]);
        if (r.agent_id === input.agent.id && r.event === 'start' && r.wave) {
          wave = r.wave;
          break;
        }
      }
    } catch {
      // no log yet: keep wave-active
    }
  }
  let stat = null;
  const tp = input.agent.transcript;
  try {
    if (tp && fs.existsSync(tp) && fs.statSync(tp).size <= MAX_TRANSCRIPT) {
      stat = analyser(linesOf(tp));
    }
  } catch {
    stat = null;
  }
  const row = hookRow({ client: adapter.id, input, event, wave, track: stat?.track ?? null });
  Object.assign(row, T.runSettingsFor?.({ agentType: input.agent.type, root: input.cwd || process.cwd(), hookEffort: input.effort?.level ?? null, observedTtl: stat?.cache_ttl ?? null }));
  if (event === 'done' && stat) {
    const { track: _track, ...counts } = stat;
    row.cumulative = true;
    Object.assign(row, counts);
    row.remark =
      `${counts.toolCall} calls, ${counts.modelTurns} turns, cache-read ${(counts.tokens.cache_read / 1e6).toFixed(1)}M, ` +
      `${counts.cache_expiry} cache-expiry, about $${counts.cost_usd} (cumulative)`;
  }
  TA.appendText(log, JSON.stringify(row) + '\n');
  // REPORT-JOIN-1: a track agent the orchestrator continued for a fix round sets its own task running.
  if (event === 'start') continuedTrackRunning(input);
  // RECEIVE-STOP-1: a track that ended with a DONE report under autonomy safe or full starts the detached auto-receive.
  if (event === 'done') autoReceiveFromStop(input, { trackId: stat?.track ?? null });
  // FIXCAP-EARLY-1: a reviewer that ended may be the round's last one. After the done row above: the child reads it.
  if (event === 'done') capQuestionFromStop(input, { trackId: stat?.track ?? null });
  // RESILIENCE-CLEANUP-1: close any open dialog wait on this subagent transcript immediately when SubagentStop fires,
  // instead of leaving it open until the parent SessionEnd.
  if (event === 'done' && tp) {
    try {
      require('./lib/dialogAlert.js').endSubagentWait(path.join(dataFolder(), 'dialog-waits'), tp);
    } catch {
      // error-ignored: best-effort end marker; waiter still closes via mtime or SessionEnd
    }
  }
  // COST-ORCH-1: one step of the parent (main) session's own usage from its transcript (lib/eventRows.js
  // updateSessionUsage, at most 16 MB per call), so its session rows carry tokens, cost by kind and pulse turns.
  try {
    if (input.session && input.transcript && input.transcript !== tp)
      require('./lib/eventRows.js').updateSessionUsage(dataFolder(), {
        session: input.session,
        transcript: input.transcript,
        idleGapMin: idleGapMin(),
        client: adapter.id,
      });
  } catch {
    // error-ignored: measurement only; the next subagent event reads the same bytes
  }
}

if (IS_ENTRY)
  main()
    .catch(() => undefined) // error-ignored: a time log hook must never stop or delay an agent
    .finally(() => process.exit(0));
