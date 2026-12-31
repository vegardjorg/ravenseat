#!/usr/bin/env node
// =============================================================
// hook-context.mjs: UserPromptSubmit hook that warns, puts the orchestrator into wind-down and finally stops when
// the conversation grows too long. See docs/orchestration.md.
//
// Why: every turn reads the whole context again. A message above 500k costs nearly three times as much as at
// 100-200k, and a pause longer than the cache lifetime (1 h on a subscription main session, 5 min with an API key) in a
// long session pays for the whole conversation again (the cache expires).
// A hard stop in the middle of orchestration costs more than it saves, so the active orchestrator gets a wind-down step.
//
// How it works (the thresholds and rules live in lib/contextGuard.js, with tests):
//   - Reads the last assistant message's `usage` in the transcript (input + cache read + cache write), which
//     is the size of the context the model actually got last time.
//   - From NOTICE (250k): a short silent reminder to the model only; the owner sees nothing (FR-14, Claude Code compacts).
//   - Sessions that are not the active orchestrator: STOP (400k) stops the message (decision: block).
//   - The active orchestrator (cursor <dataFolder>/orchestrator.json is bound to this session, see below):
//     WIND_DOWN (350k, the emergency brake) sets `windDown` in the cursor and asks the model to finish (intake, review,
//     fix rounds, merge, set done) without starting new ones, save what queue.json cannot show in handover.json
//     (`handover rule|note`; the free-text note is retired) and ask the owner to compact now (ready-made /compact line). `queue.mjs
//     next/start/fill` then refuses (exit 6) until the session is compacted. Hard stop only at STOP_ORCHESTRATOR (550k).
//   - COMPACT (280k): the active orchestrator gets a proposal to compact (systemMessage with a ready-made
//     /compact line the owner pastes in; the model cannot run /compact itself) and a reminder to save new owner rules
//     in handover.json and finish the step it is in. No wind-down, and no fixed limit on the number of compactions: the cycle
//     starts again after every compaction. A new session is only an emergency measure.
//     Why compaction over a new session: the token cost is about equal (both cost about one turn), while rotation
//     costs the owner work and waiting, and the background agents belong to the session that started them (notices and
//     fix rounds are lost on rotation). Everything important lives in files (queue.json, mission, track-result.md, handover.json), so a
//     compacted session is in practice a new session that keeps its agents. Quality safeguards: decisions written to file
//     at once, focus in the /compact line, and the queue state and a resume instruction are added back by
//     hook-after-compact.mjs (SessionStart, matcher compact).
//   - Mode (limits.autocompact in queue.json, `queue.mjs compact auto|manual`, shown in the messages): manual gives the
//     proposal above; auto says Claude Code compacts by itself (autoCompactEnabled on, window 300k), with the line only as backup.
//   - "continue:" first in the message always passes through.
//   - The limits can be overridden with CONTEXT_WARNING, CONTEXT_STOP, CONTEXT_WIND_DOWN, CONTEXT_STOP_ORCHESTRATOR and
//     CONTEXT_COMPACT (tokens).
//
// System messages are NEVER stopped for the context size: UserPromptSubmit also fires for messages Claude Code queues by itself,
// <task-notification> (background agent done) and <agent-message> (SubagentHandback report). If they were stopped, with
// "UserPromptSubmit operation blocked by hook" in the transcript, delivered tracks never reach the model and the queue freezes.
// Such messages get notice/wind-down, never block, with one exception (REPORT-JOIN-1, lib/reportJoin.js): a reviewer
// report is blocked and kept while another reviewer of the same review round still works, and its full text comes with
// the last report of the round. A HIGH and any doubt let it through at once; a track report is never held.
//
// Who is the orchestrator? The session that LAST ran `queue.mjs orchestrator pulse|start|fill` (seen in its own transcript)
// while the cursor is active. The hook binds the cursor to the session by session_id. See contextGuard.orchestratorBinding.
//
// PAUSE ADVICE: when the owner's message says they are leaving the machine ("have to go", "be back", "good night",
// "pause" and so on, whole words, English and Norwegian) and the active orchestrator session is over 150k
// (CONTEXT_PAUSE overrides), one line is added: run /compact before the break (a pause longer than the cache lifetime,
// 1 h on a subscription main session and 5 min with an API key, writes the whole context to the cache again). Advice only, never block. The rules: contextGuard.pauseAdvice/isPauseMessage, with tests.
//
// AWAY LOOP (FL-5): while an away loop is recorded as running (<dataFolder>/away-loop.json, `pulse-check --until`), a
// message from the owner in the orchestrator session adds one line, "The owner is back: stop the away loop now ...",
// and records the loop as ended. The loop's own scheduled prompt (it names `pulse-check --until`) and system messages
// do not count. Advice only, never block. The rules: lib/ownerWait.js ownerBack, tested in lib/__tests__/awayLoop.test.ts.
//
// INSTRUCTION NOTICE: when Claude's always-loaded instructions (CLAUDE.md, rules without paths:, their imports) first pass
// instructionSize.maxChars, the owner gets one systemMessage that explains why that costs and points to `ravenseat
// instructions`; again only after more than 10 % growth. Never into additionalContext (it would add to the problem), never
// in quiet guidance or with instructionSize.mode off. A stat of the paths last looked at is all an unchanged set costs
// (<dataFolder>/instruction-size.json). The rules and the text: lib/instructionNotice.js, with tests.
//
// OWNER REMINDER (REMIND-HOOK): in a main-session message (also <task-notification> and <agent-message>) while
// something waits on the owner, "N waiting on you: <ids>, answer by id" and one recommendation line per named id, from
// the queue itself (the `ravenseat decide` list). Since U3 only when the set of waiting ids changed in the session
// (OQ-QUIET), again after compaction; ownerQuestions.reminder "full" gives it every turn. Never in a track (subagent or a linked worktree), none when nothing
// waits, none with ownerQuestions.reminder off. See waitingReminder below; tested in lib/__tests__/contextGuard.test.ts.
//
// "!" LINE (PHONE-PATH-1): an owner message that starts with "!" and the CLI name ("!ravenseat resolve Q-1 --choice 1",
// typed on the phone) gets one context line: it is the owner's own command line, run with --owner-said (bangAdvice).
// Every owner message also gets the rule line that the owner is never asked to type one (OWNER-YES-RUN-1, noBangAdvice in
// hook-owner-first.mjs; tested in lib/__tests__/ownerYesRun.test.ts).
//
// MORNING BRIEF (BRIEF-1): the first owner message in the main session after 4 hours without one gets the morning brief (lib/morningBrief.js, the `ravenseat since --brief` lines) as context, once, with
// "show this brief to the owner as it is, first"; the seen mark moves to now. Never in a track. See morningBriefAdvice.
// With issues.poll on, the brief carries the "You have N new issues on GitHub" line from the timer's poll file (ISSUES-POLL-2).
// A newer Ravenseat gets one line from the update cache, never the network (UPDATE-TELL-1).
//
// Fails OPEN: any internal error gives no output and exit 0, so the hook never blocks normal work.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

// Transcript reading is shared with the track hooks (hook-track-context.mjs): lib/trackGuard.js.
const require = createRequire(import.meta.url);
// Not a queue project (no queue.config.json): do nothing. A plugin's hooks run in every project the user opens.
if (globalThis.RAVENSEAT_HOOK_LIBRARY !== true && !require('./lib/projectRoot.js').queueActive()) process.exit(0);
const { lastContext, readTail, cachedCompactions } = require('./lib/trackGuard.js');
export { lastContext };
const KV = require('./lib/contextGuard.js');
const { config, dataFolder } = require('./lib/queueConfig.js');
const { orNull, readIn } = require('./lib/smallHelpers.js');

// Main tree (config().root is always mainTree, also from a worktree) and the data folder (QUEUE_FOLDER overrides).
const MAIN_TREE = config().root;
const QUEUE_FOLDER = dataFolder();
const CURSOR = path.join(QUEUE_FOLDER, 'orchestrator.json');
const QUEUE_FILE = path.join(QUEUE_FOLDER, 'queue.json');
// Compaction count cache: { <transcript path>: { pos, n, at } } (lib/trackGuard.js cachedCompactions).
const COMPACT_COUNT = path.join(QUEUE_FOLDER, 'compact-count.json');
// The hook payload in the core's names and the hook answers (lib/clients/claude/hookInput.js).
const HK = require('./lib/clients/index.js').clientFor().hooks;

/**
 * The number of compactions in the whole transcript, counted incrementally (lib/trackGuard.js cachedCompactions): the
 * byte position and count per transcript live in <dataFolder>/compact-count.json, so each message reads only what is
 * new instead of the whole file (review 2026-11-02, M11). 0 when the transcript cannot be read.
 */
function compactionsIn(filePath) {
  try {
    return cachedCompactions(COMPACT_COUNT, filePath).n;
  } catch {
    return 0;
  }
}

function readCursor() {
  return readJson(CURSOR);
}

/** Writes the cursor atomically (tmp + rename), like queue.mjs. Errors are swallowed: the hook fails open. */
function writeCursor(m) {
  try {
    require('./lib/store/fileBackend.js').writeText(CURSOR, JSON.stringify(m, null, 2) + '\n', { mkdir: false });
  } catch {
    // error-ignored: the hook must never block a message; the wind-down is set on the next message
  }
}

function readJson(filePath) {
  return orNull(() => JSON.parse(fs.readFileSync(filePath, 'utf8'))); // node-safety-ok: a file with a BOM reads as null
}

/**
 * AUD-B5-3 (audit Bolk 5, 9b): queue.json read and parsed at most once per run (about 20 ms each on a 2 MB queue), for
 * the owner reminder, the pause advice and the compact mode. A function, so a run that needs none never reads it.
 */
function onceReader(filePath) {
  let done = false;
  let value = null;
  return () => {
    if (!done) {
      value = readJson(filePath);
      done = true;
    }
    return value;
  };
}

/**
 * The away loop advice (FL-5): when the owner writes while a loop runs, one context line to stop it, and the loop is
 * recorded as ended (so pulse-check's next tick says LOOP END even if the model missed the line). Null otherwise.
 * Friction: none; it reads one small file per orchestrator message and adds one line only when a loop runs.
 */
function awayLoopAdvice({ prompt, orchestrator }) {
  if (!orchestrator) return null;
  try {
    const OW = require('./lib/ownerWait.js');
    const state = OW.readAwayLoop(QUEUE_FOLDER);
    if (require('./lib/rescuePulse.js').isRescueLoop(state, QUEUE_FOLDER)) return null; // RESCUE-1: the owner writing does not end the rescue pulse
    if (!OW.ownerBack({ state, prompt, orchestrator, isSystem: KV.isSystemMessage(prompt) })) {
      // The offer (awayLoop.offer, off by default): a leaving phrase and no loop running gives one question to ask.
      const offer = OW.awayOfferLine({
        cfg: config(),
        orchestrator,
        isPause: KV.isPauseMessage(prompt),
        state,
        cli: require('./lib/projectRoot.js').cliCommand(),
      });
      return offer ? { additionalContext: offer } : null;
    }
    OW.writeAwayLoop(QUEUE_FOLDER, { ...state, ended: { at: new Date().toISOString(), why: 'the owner is back' } });
    return { additionalContext: OW.OWNER_BACK_LINE };
  } catch {
    return null; // error-ignored: advice only, the hook fails open
  }
}

/**
 * WAKE-ONCE-1: a track's report (an agent message or task notification with its RESULT line) gets one context line about
 * the receive the stop hook starts: it runs, so the session starts no second one, or it did not start, why and the command
 * (lib/pulseWake.js receiveNote). Only added to the message: it never holds one back. Main session only; null otherwise,
 * when the stop hook left nothing (autonomy off, another agent) or on any error.
 */
export function receiveRunsAdvice(input, queueJson, { folder = QUEUE_FOLDER, now = Date.now() } = {}) {
  try {
    const prompt = String(input?.prompt || '');
    if (!/RESULT\s+status=\w/.test(prompt) || !KV.isSystemMessage(prompt)) return null;
    if (require('./lib/ownerWait.js').inTrackSession(input)) return null;
    const runs = require('./lib/waitMode.js').runsFolder(folder);
    const starts = [];
    for (const n of fs.readdirSync(runs)) {
      const m = /^stop-receive-(.+)-(\d+)\.log$/.exec(n);
      if (m && now - Number(m[2]) < 10 * 60_000) starts.push({ id: m[1], at: Number(m[2]), text: fs.readFileSync(path.join(runs, n), 'utf8') });
    }
    const line = require('./lib/pulseWake.js').receiveNote({
      prompt,
      tasks: queueJson()?.tasks,
      runs: require('./lib/pulseRuns.js').runFacts(folder, now),
      starts,
      now,
      cli: require('./lib/projectRoot.js').cliCommand(),
    });
    return line ? { additionalContext: line } : null;
  } catch {
    return null; // error-ignored: advice only, the message goes on without it
  }
}

/**
 * The owner reminder (REMIND-HOOK): "N waiting on you: <ids>" with one recommendation per named id, in every main-session
 * turn while anything waits on the owner, read from the queue itself, so neither filtered pulse/receive output nor a
 * skipped pulse can hide it (plans/reports/owner-flow-vs-hms-2026-12-09.md, sections 3 and 5.4).
 * The list is the one `ravenseat decide` shows (cli/decide.mjs currentInbox: queueBoard.board's inbox on the queue with
 * done focus stages taken out, sorted by lib/queueDecisions.js, most impact first), without the git and transcript
 * inputs (branch state, silent or spinning tracks, a red base): those cost a git call per turn, and decide shows them.
 * Never in a track: a subagent (agent_id in the hook input) or a session whose cwd is a linked git worktree.
 * ownerQuestions.reminder off gives no line. Friction: a few lines only while something waits; it stops nothing.
 * Null when nothing waits, in a track, with the reminder off or on any error (advice only, the hook fails open).
 * The line itself is lib/ownerWait.js decideLine (REMIND-LIB), shared with hook-after-compact.mjs so the two never drift.
 */
function waitingReminder(input, queueJson = () => readJson(QUEUE_FILE)) {
  try {
    const reminder = config().ownerQuestions?.reminder;
    if (reminder === 'off') return null;
    const OW = require('./lib/ownerWait.js');
    if (OW.inTrackSession(input)) return null;
    // U3 (audit 12.12 section 4.1): OQ-QUIET, the line only when the set of waiting ids changed in this session.
    // TOKEN-17: the same session key hook-after-compact.mjs acknowledges a fitted reminder under (hookQuietSession).
    const quiet = { folder: QUEUE_FOLDER, session: OW.hookQuietSession(input.session) };
    // AUD-B5-3: the queue file's stamp lets decideLine skip the board (and the queue read) when nothing changed.
    let stamp = null;
    try {
      const st = fs.statSync(QUEUE_FILE);
      stamp = { mtimeMs: st.mtimeMs, size: st.size };
    } catch {
      stamp = null; // no queue file: no cache, decideLine reads (and finds no queue)
    }
    const line = OW.decideLine(queueJson, { reminder, now: Date.now(), quiet, stamp });
    return line ? { additionalContext: line } : null;
  } catch {
    return null; // error-ignored: a reminder only, the hook fails open
  }
}

/**
 * TOKEN-2: ownerQuestions.ack remind. A message from the owner gets the receipt reminder in its own context line
 * (lib/clients/claude/ownerPending.js ACK_REMIND_LINE), so the model writes the receipt in its answer and no tool call
 * is denied for it (strict, the deny in hook-owner-first.mjs, costs one model round per message). Only the main
 * session (never a track) and only an owner message: a system message Claude Code queues by itself (a task
 * notification, an agent hand-back) or a Ravenseat loop prompt gets none. RAVENSEAT_OWNER_ACK overrides the file,
 * RAVENSEAT_OWNER_FIRST=off turns it off as it does the deny. Null otherwise or on any error (advice only).
 */
function ackRemind(input) {
  try {
    if (process.env.RAVENSEAT_OWNER_FIRST === 'off') return null;
    const OP = require('./lib/clients/claude/ownerPending.js');
    if (OP.ackMode(config().ownerQuestions?.ack, process.env.RAVENSEAT_OWNER_ACK) !== 'remind') return null;
    const prompt = String(input.prompt || '');
    if (!prompt.trim() || KV.isSystemMessage(prompt)) return null;
    if (require('./lib/clients/claude/entries.js').isLoopPrompt(prompt)) return null;
    if (require('./lib/ownerWait.js').inTrackSession(input)) return null;
    return { additionalContext: OP.ACK_REMIND_LINE };
  } catch {
    return null; // error-ignored: a reminder only, the hook fails open
  }
}

/**
 * OWNER-RECEIPT-1: ownerQuestions.ack receipt. An owner message sent while the session works gets a receipt from code:
 * the owner sees one line (a check mark and the local time) and the model is told not to write one. Every owner message,
 * also to an idle session, tells the model to give one short reply that ends the turn. Which messages count:
 * lib/clients/claude/ownerPending.js midTurnOwnerMessages, isOwnerMessage. Each queued message is claimed once, so it
 * never gets two receipts. Null otherwise, in a track, for a client with no systemMessage, or on any error.
 */
function ackReceipt(input, tail, now) {
  try {
    const OP = require('./lib/clients/claude/ownerPending.js');
    if (process.env.RAVENSEAT_OWNER_FIRST === 'off') return null;
    if (OP.ackMode(config().ownerQuestions?.ack, process.env.RAVENSEAT_OWNER_ACK) !== 'receipt') return null;
    const receipt = HK.message(OP.receiptLine(now));
    if (!receipt?.systemMessage || require('./lib/ownerWait.js').inTrackSession(input)) return null;
    const waiting = OP.midTurnOwnerMessages(tail, { prompt: input.prompt, now });
    if (waiting.length && claimReceipt(input.session ?? input.transcript, waiting, now - OP.QUEUED_MAX_MS)) {
      return { ...receipt, additionalContext: OP.ACK_RECEIPT_LINE };
    }
    return OP.isOwnerMessage(tail, input.prompt) ? { additionalContext: OP.ACK_IDLE_LINE } : null;
  } catch {
    return null; // error-ignored: no receipt when it cannot be known or marked, the message goes on
  }
}

/**
 * Claims the oldest of `times` (the enqueue times of waiting messages) that has no receipt yet: one empty file per
 * message in a folder per session, made with the exclusive flag, so two hook runs never claim the same one. Marks from
 * before `oldest` are removed. False when all have one; throws when a mark cannot be written.
 */
function claimReceipt(session, times, oldest) {
  const id = require('node:crypto').createHash('sha1').update(`${QUEUE_FOLDER}\0${session}`).digest('hex').slice(0, 16);
  const dir = path.join(process.env.CONTEXT_WARN_STATE || require('node:os').tmpdir(), `ravenseat-owner-ack-receipt-${id}`);
  fs.mkdirSync(dir, { recursive: true });
  for (const name of fs.readdirSync(dir)) if (Number(name) < oldest) fs.rmSync(path.join(dir, name), { force: true });
  return times.some((at) => {
    try {
      fs.writeFileSync(path.join(dir, String(at)), '', { flag: 'wx' });
      return true;
    } catch (e) {
      if (e.code === 'EEXIST') return false;
      throw e;
    }
  });
}

/**
 * Should the context-size warning for this assessment be given (U3)? True for a block (stop) and a fresh wind-down,
 * and for the first turn at each threshold (notice, compact, windDown) in a session. The threshold last warned about is
 * a small mark per session in the temp folder; action "none" clears it. Without a session id, or when the mark cannot
 * be read or written, the warning comes (fail open: a repeated line, never a hidden one). CONTEXT_WARN_STATE overrides
 * the folder.
 */
function onceAt(sessionId, b) {
  if (!sessionId) return b.action !== 'none';
  const dir = process.env.CONTEXT_WARN_STATE || require('node:os').tmpdir();
  // Keyed on the data folder and the session, so two projects (or two test folders) never share a mark.
  const id = require('node:crypto').createHash('sha1').update(`${QUEUE_FOLDER}\0${sessionId}`).digest('hex').slice(0, 16);
  const mark = path.join(dir, `ravenseat-context-warned-${id}`);
  try {
    if (b.action === 'none') {
      fs.rmSync(mark, { force: true });
      return false;
    }
    const key = b.key ?? b.action;
    if (b.action === 'stop' || b.setWindDown) {
      fs.writeFileSync(mark, key);
      return true;
    }
    let last = null;
    try {
      last = fs.readFileSync(mark, 'utf8').trim();
    } catch {
      last = null; // no mark yet
    }
    if (last === key) return false;
    fs.writeFileSync(mark, key);
    return true;
  } catch {
    return b.action !== 'none'; // error-ignored: the warning comes as before
  }
}

/**
 * PHONE-PATH-1: a "!" owner message ("!ravenseat resolve Q-1 --choice 1", typed on the phone, where it arrives as text)
 * is the owner's own command line: one context line says so (lib/approvalAsk.js bangLine, BANG_LINE_NOTE), so the model
 * runs it with --owner-said and the owner line guard passes it. Main session only, never a system message; null
 * otherwise or on any error (advice only).
 */
export function bangAdvice(input) {
  try {
    const prompt = String(input?.prompt || '');
    if (!prompt.trim() || KV.isSystemMessage(prompt)) return null;
    if (require('./lib/ownerWait.js').inTrackSession(input)) return null;
    const AA = require('./lib/approval/bangLine.js');
    return AA.bangLine(prompt) ? { additionalContext: AA.BANG_LINE_NOTE } : null;
  } catch {
    return null; // error-ignored: advice only, the hook fails open
  }
}

/**
 * BRIEF-1: the morning brief, once, on the first owner message after 4 hours (MB.AUTO_BRIEF_HOURS) without one
 * (lib/morningBrief.js autoBriefStep: the last owner message time in <dataFolder>/owner-active.json, the seen mark
 * moves to now). Main session only: never in a track, a system message or a loop prompt. The brief is the same as
 * `ravenseat since --brief` without the unpushed count (no git call in a hook). Null otherwise or on any error.
 */
function morningBriefAdvice(input, queueJson) {
  try {
    const prompt = String(input.prompt || '');
    const owner =
      !!prompt.trim() &&
      !KV.isSystemMessage(prompt) &&
      !require('./lib/clients/claude/entries.js').isLoopPrompt(prompt) &&
      !require('./lib/ownerWait.js').inTrackSession(input);
    const MB = require('./lib/morningBrief.js');
    let news = null;
    const build = (from) => {
      const now = Date.now();
      const live = queueJson();
      if (!live) return [];
      const AWAY = require('./lib/awaySummary.js');
      let queue = live;
      try {
        queue = require('./lib/queueArchive.js').withArchive(live, QUEUE_FOLDER);
      } catch {
        queue = live; // no archive: the live queue
      }
      let rows = [];
      try {
        const log = require('./lib/queueConfig.js').timeLog();
        rows = require('./lib/timeCost.js').readRows(require('./lib/timeLogArchive.js').readText(log, { from }));
      } catch {
        rows = []; // no time log: the lines from it are left out
      }
      const w = AWAY.resolveWindow({ from, now });
      const groups = MB.waitingGroups(live, now);
      const summary = AWAY.awaySummary({ queue, rows, from: w.from, to: w.to, waiting: null, max: 0 });
      const cli = require('./lib/projectRoot.js').cliCommand();
      // ISSUES-POLL-2: the new GitHub issues line from the timer's poll file (issues.poll off: no read, no line; no gh).
      const issues = MB.issuesLine({ config: config(), folder: QUEUE_FOLDER, root: MAIN_TREE, cli });
      news = MB.updateNews({ config: config(), folder: QUEUE_FOLDER, mainTree: MAIN_TREE, cli });
      return MB.morningBrief({ queue, rows, summary, from: w.from, to: w.to, groups, issues, update: news.line }, { cli });
    };
    const text = MB.autoBriefStep({ folder: QUEUE_FOLDER, owner, build });
    if (text) news?.told();
    return text ? { additionalContext: text } : null;
  } catch {
    return null; // error-ignored: advice only, the hook fails open
  }
}

/** Adds an advice's text (pause advice, away loop, reminders) to the context hook's output (a block stands alone). */
function merge(out, advice) {
  if (!advice) return out;
  if (out?.decision === 'block') return out;
  const sys = [out?.systemMessage, advice.systemMessage].filter(Boolean).join('\n');
  const ctx = [HK.contextOf(out), advice.additionalContext].filter(Boolean).join('\n');
  return {
    ...(out ?? {}),
    ...(sys ? HK.message(sys) : null), // no owner text: no empty message in the answer
    ...HK.context('UserPromptSubmit', ctx),
  };
}

/**
 * REPORT-JOIN-1 (lib/reportJoin.js): what this message is to the held reviewer reports. `hold`: the reason to block it
 * with; else addTo(out) adds the reports held before it, or names the ones still held (once per session and set), after
 * the other advice, so the joint text knows the room that is left. Only in the main session; an error adds nothing.
 */
function reportJoin(input, { tail, queueJson, now }) {
  const none = { hold: null, addTo: (out) => out };
  try {
    if (require('./lib/ownerWait.js').inTrackSession(input)) return none;
    const RJ = require('./lib/reportJoin.js');
    const rows = (from) =>
      require('./lib/timeCost.js').readRows(require('./lib/timeLogArchive.js').readText(require('./lib/queueConfig.js').timeLog(), { from }));
    const r = RJ.onMessage({ prompt: String(input.prompt || ''), transcript: input.transcript, tail, folder: QUEUE_FOLDER, queue: queueJson, rows, now });
    if (r.action === 'hold') return { hold: r.reason, addTo: none.addTo };
    return {
      hold: null,
      addTo(out) {
        if (out?.decision === 'block') return out;
        const notice = RJ.noticeOnce({ folder: QUEUE_FOLDER, queue: queueJson, session: input.session });
        const note = r.note ?? ''; // PLANREV-FILES-1: this report has no FINDINGS line and does not count
        const used = (HK.contextOf(out) ?? '').length + notice.length + note.length + 3;
        const joint = r.textFor?.(Math.max(0, RJ.JOINT_MAX - used)) ?? '';
        const text = [note, joint, notice].filter(Boolean).join('\n');
        return text ? merge(out, { additionalContext: text }) : out;
      },
    };
  } catch {
    return none; // error-ignored: the message goes through as before
  }
}

/** One hook run. `given` is the hook payload (a library caller); without it the payload is read from stdin. */
export async function main(given = null) {
  const raw = given ?? (await readIn());
  const queueJson = onceReader(QUEUE_FILE); // AUD-B5-3: one queue.json read per run
  // HOOK-MERGE-1 (GUARD-INVENTORY 4.3): the thinking level (hook-effort.mjs) is recorded here, in this process, on
  // every message, instead of one node start of its own. First, so a message without a transcript still records it.
  // HOST-REV-1: a helper Ravenseat started itself is not the owner's session: its level is not recorded as the session's,
  // and it does not use up the owner's instruction notice below. The context limits still hold for it.
  const helper = require('./lib/ownerWait.js').isHelperRun();
  try {
    if (!helper) (await import('./hook-effort.mjs')).recordEffort(raw);
  } catch {
    // error-ignored: the effort record never stops the message, as hook-effort.mjs did
  }
  const input = HK.read(raw);
  if (!input.transcript) return;
  const tail = readTail(input.transcript);
  const n = lastContext(tail);
  const g = KV.limits(process.env);
  const now = Date.now();
  const sessionId = input.session ?? null;
  // The binding is checked on every message (also below the notice limit): a new orchestrator session with a small context
  // must take the cursor and reset the previous session's wind-down as soon as it has run an orchestrator call.
  const bind = KV.orchestratorBinding({
    cursor: readCursor(),
    sessionId,
    lastCall: KV.lastOrchestratorCall(tail),
    now,
  });
  // REPORT-JOIN-1: before the advice below, which marks what it said as said: a held message says nothing.
  const join = reportJoin(input, { tail, queueJson, now });
  if (join.hold) {
    if (bind.changed) writeCursor(bind.cursor);
    process.stdout.write(JSON.stringify(HK.block(join.hold)));
    return;
  }
  // Pause advice: the owner says they are leaving, and the orchestrator session is over 150k. Advice only, never block.
  // The compact mode (FL-7): in auto mode the tip is never given. queue.json is read only when the tip would be given
  // (orchestrator, a pause message), not on every message.
  const pausePrompt = String(input.prompt || '');
  const pause = KV.pauseAdvice({
    prompt: pausePrompt,
    n,
    orchestrator: bind.orchestrator,
    threshold: Number(process.env.CONTEXT_PAUSE) || KV.PAUSE_THRESHOLD,
    mode: bind.orchestrator && KV.isPauseMessage(pausePrompt) ? KV.compactMode(queueJson()) : 'manual',
  });
  // The away loop (FL-5, lib/ownerWait.js): the owner writes in the orchestrator session while a loop is recorded as
  // running, so the loop is recorded as ended and the model is told to stop it. Advice only; an error never blocks.
  const away = awayLoopAdvice({ prompt: pausePrompt, orchestrator: bind.orchestrator });
  // The instruction notice goes to the owner only (systemMessage); an error in it must never take down the context guard.
  let instructions = null;
  try {
    const text = helper ? null : require('./lib/instructionNotice.js').check({
      folder: QUEUE_FOLDER,
      root: MAIN_TREE,
      config: config(),
      quiet: () => require('./lib/guidance.js').readQuiet(QUEUE_FOLDER),
      cli: require('./lib/projectRoot.js').cliCommand(),
      now,
    });
    if (text) instructions = HK.message(text);
  } catch {
    instructions = null;
  }
  // The owner reminder (REMIND-HOOK): every main-session turn while something waits on the owner, never in a track.
  const waiting = require('./lib/skillHint.js').addTo(waitingReminder(input, queueJson), { input, folder: QUEUE_FOLDER }); // U5: + skill hint
  // TOKEN-2: ownerQuestions.ack remind, the receipt reminder; OWNER-RECEIPT-1: ack receipt, the receipt (never a deny).
  const ack = ackRemind(input) ?? ackReceipt(input, tail, now);
  // PHONE-PATH-1: a "!" owner message is the owner's own command line. OWNER-YES-RUN-1: every owner message then gets
  // the line that the owner is never asked to type one (hook-owner-first.mjs).
  let bang = bangAdvice(input);
  try {
    bang = (await import('./hook-owner-first.mjs')).noBangAdvice(input, bang);
  } catch {
    // error-ignored: advice only, the other context stands
  }
  const receiving = receiveRunsAdvice(input, queueJson); // WAKE-ONCE-1: a track's report whose receive runs already
  const brief = morningBriefAdvice(input, queueJson); // BRIEF-1: the morning brief, once on the owner's return
  if (n == null || n < Math.min(g.notice, g.windDown, g.compact)) {
    if (n != null) onceAt(sessionId, { action: 'none' });
    if (bind.changed) writeCursor(bind.cursor);
    const out = join.addTo([brief, pause, away, instructions, waiting, ack, bang, receiving].reduce(merge, null));
    if (out) process.stdout.write(JSON.stringify(out));
    return;
  }
  let cursor = bind.cursor;
  // Compactions are counted in the WHOLE transcript (the tail is not enough), and only for the orchestrator above COMPACT.
  // Counted incrementally (only the bytes since the last message are read). The count is only shown in the message.
  const compactions =
    bind.orchestrator && n >= Math.min(g.compact, g.windDown) ? compactionsIn(input.transcript) : 0;
  const mode = bind.orchestrator ? KV.compactMode(queueJson()) : 'manual';
  const b = KV.assess({
    n,
    prompt: String(input.prompt || ''),
    orchestrator: bind.orchestrator,
    inWindDown: KV.inWindDown(cursor, sessionId),
    g,
  });
  if (b.setWindDown) cursor = KV.withWindDown(cursor, { sessionId, n, now });
  if (bind.changed || b.setWindDown) writeCursor(cursor);

  // U3 (audit 12.12 section 4.1): a context-size warning once per threshold per session, not on every turn. A block
  // (stop) and the first wind-down message always come; the record is cleared when the context falls below the notice
  // level again (after a compaction), so the next crossing warns again.
  // The threshold is keyed with the compaction count and the compact mode: a compaction seen since, or a mode change,
  // is a new crossing.
  const warning = onceAt(sessionId, { ...b, key: `${b.action}:${compactions}:${mode}` })
    ? KV.hookOutput(b, { n, orchestrator: bind.orchestrator, g, compactions, mode })
    : null;
  const out = merge(merge(merge(merge(warning, brief), pause), away), instructions);
  const withWaiting = join.addTo([waiting, ack, bang, receiving].reduce(merge, out));
  if (withWaiting) process.stdout.write(JSON.stringify(withWaiting));
}

// Imported as a library (tests set globalThis.RAVENSEAT_HOOK_LIBRARY before the import, as for the push guard): no
// stdin read and no exit; the caller runs main(payload). A real hook process never has the flag.
if (globalThis.RAVENSEAT_HOOK_LIBRARY !== true) main().catch(() => process.exit(0));
