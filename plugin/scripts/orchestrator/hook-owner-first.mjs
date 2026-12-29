#!/usr/bin/env node
// =============================================================
// hook-owner-first.mjs: PreToolUse hook (Bash, PowerShell, Agent) for the main session. A queue step (fill, start,
// merge, receive, resume, approve, triage, batch pack, wait) or the start of a track, reviewer or triage agent is
// denied while a message from the owner has no answer (lib/ownerPending.js reads the transcript tail). Owner 11.12:
// the queue ran on for 20 minutes while the owner's questions waited; a rule in the instructions was not enough.
// OWNER-FIRST-SOFT-1 (owner 17.12, design B), LOCK-GUARD-1 (owner 17.12): only a push waits; every other queue step
// runs with a note to answer first, and a stop word in the message adds a line to the note (never a hold).
//
// Only the main session (no agent_id in the payload) and only in a project with queue.config.json. Fails OPEN: a
// missing or unreadable transcript, a bad payload or any error gives no decision. Off with
// RAVENSEAT_OWNER_FIRST=off. Reads at most the last 256 KB of the transcript.
// OWNER-ACK (owner 11.12): a tool call this file or the push guard sees gets a note, once per owner message, while a
// message that has come in has had no line of text since, so the owner gets a receipt first. Off by default since U3 (owner 12.12, Q-U1): on with
// ownerQuestions.ack strict (or true) in queue.config.json or RAVENSEAT_OWNER_ACK=strict|on; RAVENSEAT_OWNER_ACK=off
// still turns it off. TOKEN-2: ack remind never denies here (the reminder comes at prompt submit, hook-context.mjs).
// HOOK-MERGE-1 (GUARD-INVENTORY 4.3): the decision is ownerFirstDeny below, and hook-push-guard.mjs runs it for Bash,
// PowerShell and Monitor in its own process. hooks.json and settings.queue.json start this file for the only other tools
// it has an answer to: AskUserQuestion (the popup deny) and Agent and Task (the note when a queue agent starts). A read
// or an edit starts no process for it.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
// Q-U3 (owner 12.12): surely outside a Ravenseat project (lib/outsideProject.js, node builtins only): exit at once.
// Only as a hook process: imported (the push guard, a test), the importer decides.
try {
  if (process.argv[1] && /hook-owner-first\.mjs$/i.test(process.argv[1]) && require('./lib/outsideProject.js').outside()) process.exit(0);
} catch {
  // error-ignored: not sure, the payload's folder decides below
}
// U3 (audit 12.12 P1-1): this hook runs on every tool call of the main session. The owner message and the answer after
// it sit at the end of the transcript; 256 KB holds many turns. A message further back than that is missed, which fails
// open (no decision), as a missing transcript does. Was 3 MB, read and parsed on every call.
// OWNER-FIRST-SETTINGS-1 (owner 16.12): the hold is also off with the hidden row ownerFirst.enabled off (the env var
// above still works), and AskUserQuestion is denied while the hidden row ownerQuestions.popup is off (the default).
const TAIL = 256 * 1024;

// A project with queue.config.json AND a queue.json in its data folder (lib/projectRoot.js hasQueue): a project set up
// but with no queue yet has no queue steps to hold. Returns the project folder, or null.
function projectWithQueue(dir) {
  let d = path.resolve(dir || '.');
  for (let i = 0; i < 12; i++) {
    if (fs.existsSync(path.join(d, 'queue.config.json')) || fs.existsSync(path.join(d, '.ravenseat', 'queue.config.json'))) {
      // V1 (P1-3): in a linked worktree the queue's data folder lives in the main tree (it is not in git), so the
      // folder is read there: the same place under the main tree as `d` is under the worktree's top.
      const PR = require('./lib/projectRoot.js');
      const tree = PR.gitTree(d);
      const main = tree && tree.main !== tree.top ? path.join(tree.main, path.relative(tree.top, d)) : d;
      if (PR.hasQueue({ main: d })) return d;
      return main !== d && PR.hasQueue({ main }) ? main : null;
    }
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
  return null;
}

/**
 * Q-U1 (owner 12.12): OWNER-ACK is off by default. TOKEN-2: ownerQuestions.ack is off | remind | strict (true = strict
 * for old configs, lib/clients/claude/ownerPending.js ackMode); only strict denies here. remind gives the reminder in
 * the owner's prompt context (hook-context.mjs) and never denies. RAVENSEAT_OWNER_ACK=off|remind|strict|on overrides
 * the file. Read straight from the config file (configHome), no queueConfig.js.
 */
function ownerAckStrict(cfg, ackMode) {
  return ackMode(cfg?.ownerQuestions?.ack ?? false, process.env.RAVENSEAT_OWNER_ACK) === 'strict';
}

/**
 * The project's queue.config.json as parsed JSON, read once per call. An unreadable file has every default, and
 * configError, as lib/queueConfig.js config() marks it: the owner's override word is not known then.
 */
function readConfig(project) {
  try {
    const file = require('./lib/projectRoot.js').configHome(project).configFile;
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) || { configError: true };
  } catch {
    return { configError: true }; // error-ignored: an unreadable config keeps the defaults
  }
}

/** An on/off value from the file: false, "off", "false" and 0 are off; anything else (or missing) is the default. */
function onOff(value, dflt) {
  if (value === undefined || value === null) return dflt;
  if (value === false || value === 0 || /^(?:off|false|no|0)$/i.test(String(value))) return false;
  return true;
}

/**
 * OWNER-FIRST-SETTINGS-1 (owner 16.12, rule of 09.12: questions go in chat; a popup only after a yes there): the hidden
 * row ownerQuestions.popup (off by default). Off, an AskUserQuestion in a queue project's main session is denied with
 * this reason, whatever ownerQuestions.mode says (review M1). ownerFirst.enabled off turns the owner-first rules off,
 * so it lets the popup through as well.
 */
const POPUP_REASON =
  'OWNER QUESTIONS IN CHAT: no popup. Ask in chat instead: the question in plain text with its context and ' +
  '"Recommend: X, because Y", then end the turn and wait for the owner\'s answer. ' +
  'I asked in chat instead of a popup by default (ownerQuestions.popup off). To change it: ravenseat settings set ownerQuestions.popup on.';

/** True when the popup may run: ownerQuestions.popup on, or ownerFirst.enabled off. */
function popupAllowed(cfg) {
  return onOff(cfg?.ownerQuestions?.popup, false) || !onOff(cfg?.ownerFirst?.enabled, true);
}

/**
 * AUD-B3-4 (B6): while the owner is away (lib/awayMode.js: ravenseat away on, approvals.mode queue, or the night window)
 * an AskUserQuestion is denied whatever ownerQuestions.popup and ownerFirst.enabled say: no one sees the popup, and a
 * question in chat would hold the queue all night. The question goes to the owner's decide list instead.
 */
export const AWAY_POPUP_REASON =
  'OWNER AWAY: no popup and no wait in chat. Register the question for the owner with ravenseat question <id> ' +
  '(--text, --context, --recommendation, --choice ...), then go on with other work; the owner answers it in ' +
  '/ravenseat:decide or on the board.';

/** OWNER-YES-RUN-1 (owner 18.12): the rule every owner message carries, so it outlives a compaction. */
export const NO_BANG_LINE =
  'Never ask the owner to type a ! command; ask one question naming the change, run it with --by owner --owner-said on yes.';

/**
 * OWNER-YES-RUN-1: NO_BANG_LINE as context for an owner message in the main session, after `first` (another advice for
 * the same message, or null). `first` alone for a system message, a loop prompt, an empty prompt, a track, or on any
 * error (advice only). For the UserPromptSubmit hook (hook-context.mjs): this file's own hook runs on tool calls only.
 * @param {object | null} input the payload in the core's names (hookInput.js read)
 * @param {{ additionalContext?: string } | null} [first]
 */
export function noBangAdvice(input, first = null) {
  try {
    const prompt = String(input?.prompt || '');
    const E = require('./lib/clients/claude/entries.js');
    if (!prompt.trim() || E.isSystemMessage(prompt) || E.isLoopPrompt(prompt)) return first;
    if (require('./lib/ownerWait.js').inTrackSession(input)) return first;
    return { ...first, additionalContext: [first?.additionalContext, NO_BANG_LINE].filter(Boolean).join('\n') };
  } catch {
    return first; // error-ignored: advice only, the other advice stands
  }
}

/** The queue's data folder for a project folder: QUEUE_FOLDER, else the config's dataFolder (default scripts/.queue). */
function dataFolderOf(project, cfg) {
  if (process.env.QUEUE_FOLDER) return path.resolve(process.env.QUEUE_FOLDER);
  const own = typeof cfg?.dataFolder === 'string' && cfg.dataFolder ? cfg.dataFolder : 'scripts/.queue';
  return path.resolve(project, own);
}

/** True when away mode is on for this project. Never throws: an error is at home (lib/awayMode.js awayFor). */
export function ownerAway(project, cfg) {
  try {
    return require('./lib/awayMode.js').awayFor(cfg, dataFolderOf(project, cfg)).on === true;
  } catch {
    return false; // error-ignored: at home, the popup rules below decide
  }
}

function readTail(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, TAIL);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    return buf.toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

// OWNER-FIRST-SOFT-1 (owner 17.12, design B; before it a fast owner message kept the queue from starting work, only 1
// of 4 tracks ran): only the steps the owner's message can change wait for the answer. LOCK-GUARD-1: of those only a
// push still waits; resolve, approve, decide, add, cancel, park, set and settings set|unset|reset run with the note.
// Routine steps already decided (lib/clients/claude/ownerPending.js isQueueStep: fill, start, merge incl.
// --resume, receive, resume, triage, batch pack, wait; plus wiring, review-item, pulse-check, orchestrator pulse (it
// starts fixes too, PULSE-SELF-1) and the Agent start of a track, reviewer or triage) run with a note. Reads (show, info, ...) are no step, as before.
// LOCK-GUARD-1 (owner 17.12, "Its not a bank, its git, rollback a click away"): only a push still waits for the answer.
// The owner-affecting steps (resolve, approve, decide, add, cancel, park, set, settings) run with the same note as the
// routine steps; the model reads the message and judges. They stay named here so the note can say which kind ran.
const QUEUE_CMD = String.raw`\b(?:ravenseat(?:\.mjs)?|queue\.mjs)["']?\s+`;
// PUSH-FRICTION-1 (P0-3): the word ends at no hyphen either, so `ravenseat push-check` (a read) is no step; there is no
// `ravenseat push` command, so the one hard step is a git push (runsPush below).
const OWNER_STEP = new RegExp(`${QUEUE_CMD}(resolve|approve|decide|add|cancel|park|set|settings\\s+(?:set|unset|reset))(?![-\\w])`);
/** The text of a git push, read only when the line itself cannot be (runsPush). */
const GIT_PUSH = /\bgit\b.*\bpush\b/s;
// The flags `orchestrator` can have before its subcommand (cli/orchestrator.mjs cmdOrchestrator: three take a value).
const ORCH_FLAGS = String.raw`(?:\s+--(?:session|event|host)(?:\s+|=)(?:"[^"]*"|'[^']*'|[^\s"']+)|\s+--(?!(?:session|event|host)\b)[-\w]+)*`;
const ROUTINE_EXTRA = new RegExp(`${QUEUE_CMD}(wiring|review-item|pulse-check|orchestrator${ORCH_FLAGS}\\s+pulse)\\b`);

/**
 * Does the line run a git push? The push guard's own reading of the commands (lib/shellCommands.js isPushLine), so a commit
 * message or a search that mentions one is no push and `git -C <path> push` is. A line without the letters of the word
 * (quotes and escapes taken off) loads nothing. A reading that fails falls back to the text, which holds more, not less.
 */
function runsPush(line, powershell) {
  if (!/push|send-pack/i.test(line.replace(/["'`^\\\s]/g, ''))) return false;
  try {
    return require('./lib/shellCommands.js').isPushLine(line, powershell);
  } catch {
    return GIT_PUSH.test(line); // error-ignored: the text alone decides
  }
}

/** Is the owner's message the push order itself (lib/pushBatch.js isPushOrder)? A reading that fails is no: the push waits. */
function isOrder(text, cfg) {
  try {
    return require('./lib/pushBatch.js').isPushOrder(text, cfg);
  } catch {
    return false; // error-ignored: the push waits for the answer, as for any message
  }
}

/**
 * Is the owner's message the override word for this held push, with no stop word in it (lib/ownerOverride.js answersHold)?
 * The held line says to run the same call again after it. A reading that fails is no: the push waits.
 */
function isOverride(p, text, project, cfg) {
  try {
    return stopWordIn(text) === null && require('./lib/ownerOverride.js').answersHold(p, { cfg, folder: dataFolderOf(project, cfg) });
  } catch {
    return false; // error-ignored: the push waits for the answer, as for any message
  }
}

/**
 * The queue step of a shell line: { name, hard } or null. hard: it waits for the owner's answer; otherwise it is
 * routine and runs with a note. `isQueueStep`: ownerPending.js's reader of the routine steps (approve in it is hard).
 * @param {unknown} command
 * @param {(c: string) => string | null} isQueueStep
 * @param {boolean} [powershell] the line is the PowerShell tool's
 * @returns {{ name: string, hard: boolean } | null}
 */
export function stepOf(command, isQueueStep, powershell = false) {
  const line = String(command || '');
  if (runsPush(line, powershell)) return { name: 'push', hard: true };
  const owner = OWNER_STEP.exec(line);
  if (owner) return { name: owner[1].replace(/\s+/g, ' '), hard: false };
  const routine = isQueueStep(line);
  if (routine) return { name: routine, hard: false };
  const extra = ROUTINE_EXTRA.exec(line);
  return extra ? { name: extra[1].startsWith('orchestrator') ? 'orchestrator pulse' : extra[1], hard: false } : null;
}

// A stop, wait or hold word in the waiting owner message (owner 17.12). Whole words only, so "threshold" or "waiting"
// do not count. LOCK-GUARD-1 (owner 17.12: "Wait 7 minutes.... Start a reviewer" held the reviewer): a stop word no
// longer holds anything in code; it adds a line to the note that tells the model to read the message and judge.
// LANG-WORDS-2 (owner 17.12): a minimal English set, only a code backstop; the soft note asks the model to read a stop
// or wait in any language (STOP_ANY_LANGUAGE).
const STOP_WORD = /(?:^|[^\p{L}\p{N}])(stop|wait|hold)(?=$|[^\p{L}\p{N}])/iu;

/** LANG-WORDS-2: the soft note's line for a stop in any language (the model reads the owner's message). */
const STOP_ANY_LANGUAGE = "If the owner's message asks to stop or wait, in any language, hold further queue steps and answer first.";

/** The first stop word in the owner's text (lower case, spaces folded), or null. */
export function stopWordIn(text) {
  const m = STOP_WORD.exec(String(text ?? ''));
  return m ? m[1].toLowerCase().replace(/\s+/g, ' ') : null;
}

/** The first line of a push hold when the waiting message also holds a stop word. */
function stopLine(word) {
  return `OWNER FIRST (stop word "${word}"): the waiting owner message says to stop or wait, and a push waits for the answer.`;
}

/**
 * LOCK-GUARD-1: the note's line for a stop word: never a hold, the model reads the whole message and judges ("Wait 7
 * minutes.... Start a reviewer" asks for the reviewer now).
 */
export function stopNote(word) {
  return (
    `The message holds "${word}": read the whole message and judge whether this step is what the owner wants now; ` +
    'if the owner asked to stop or wait for it, end the turn instead of running it.'
  );
}

/** The note of a step let through: the step runs, and the owner's answer comes first in this message. */
export function softNote(state, step, stop = null) {
  const flat = redacted(state.text).replace(/\s+/g, ' ').trim();
  const excerpt = flat.length > EXCERPT_CHARS ? `${flat.slice(0, EXCERPT_CHARS)}...` : flat;
  const who = state.waiting ? 'a queued owner message waits to be read' : `the owner wrote at ${state.at || 'time unknown'} and has no answer yet`;
  return (
    `OWNER FIRST (note): ${who} ("${excerpt}"). ${step} runs: answer the owner first in this message. ` +
    `${stop ? `${stopNote(stop)} ` : ''}${STOP_ANY_LANGUAGE} Only a push waits for the answer.` +
    // PUSH-FRICTION-1: an answer already written in this message is not in the transcript yet; it is not written twice.
    (state.waiting ? '' : ` ${require('./lib/clients/claude/ownerPending.js').SAME_MESSAGE_LINE}`)
  );
}

/** The notes of routine steps let through, per payload (the push guard reads it after ownerFirstDeny, same object). */
const NOTES = new WeakMap();

/**
 * OWNER-FIRST-SOFT-1: the note for a payload ownerFirstDeny let through as a routine step, or null. LOCK-GUARD-1: plus
 * the owner line notes the push guard's owner call check left in this process (lib/approvalAsk.js takeOwnerLineNotes:
 * a stale or spent line that passed, an --owner-said taken from the newest line), read once.
 */
export function ownerFirstNote(p, { lineNotes = true } = {}) {
  const own = (p && typeof p === 'object' && NOTES.get(p)) || null;
  let line = [];
  try {
    // AUD-B3-7 (C4): this hook's own process (main below) runs no owner call check, so it has no line notes to take and
    // does not load lib/approvalAsk.js for them (about 12 ms on every non-shell tool call).
    if (lineNotes) line = require('./lib/approval/lineNotes.js').takeOwnerLineNotes();
  } catch {
    line = []; // error-ignored: the step's own note stands
  }
  const all = [own, ...line].filter(Boolean);
  return all.length ? all.join('\n') : null;
}

/**
 * HOOK-MERGE-1 (GUARD-INVENTORY 4.3): the OWNER-FIRST / OWNER-ACK decision for one hook payload in the core's names
 * (lib/clients/claude/hookInput.js read), or null for no decision. hook-push-guard.mjs runs it in its own process for
 * Bash, PowerShell and Monitor, so this hook's own entry needs only the tools the push guard does not see (all others).
 * May write the OWNER-ACK mark (once per owner message), as the hook always did; a mark it cannot write is one stderr
 * line and no decision. The queue-step hold is off with ownerFirst.enabled off (OWNER-FIRST-SETTINGS-1) or
 * RAVENSEAT_OWNER_FIRST=off (which also turns OWNER-ACK off, as before). An AskUserQuestion is denied with
 * ownerQuestions.popup off (the default); that rule needs no transcript and has its own switch.
 * @param {object | null} p
 * @returns {{ reason: string, rule: string } | null}
 */
export function ownerFirstDeny(p) {
  const d = ownerFirstDecision(p);
  // FIXUSER-1 (FR-118): the refused call never runs, so the push guard's decision after this one (same process) must not
  // spend the owner line for it (lib/approvalAsk.js holdOwnerSpend); the retry after the answer passes on the same line.
  if (d && p?.transcript) {
    try {
      require('./lib/approval/spend.js').holdOwnerSpend(p.transcript);
    } catch {
      // error-ignored: without the hold the line is spent as before; the refusal stands
    }
  }
  return d;
}

/** ownerFirstDeny's decision itself (see there). */
function ownerFirstDecision(p) {
  if (!p || !p.tool || !p.agent || p.agent.id || p.agent.type) return null; // a subagent: the owner talks to the main session
  const popup = p.tool.name === 'AskUserQuestion';
  if (!popup && process.env.RAVENSEAT_OWNER_FIRST === 'off') return null;
  const project = p.transcript || popup ? projectWithQueue(p.cwd) : null;
  if (!project) return null;
  const cfg = readConfig(project);
  if (popup && ownerAway(project, cfg)) return { reason: AWAY_POPUP_REASON, rule: 'owner-popup' }; // refusal: owner-popup-away
  if (popup && !popupAllowed(cfg)) return { reason: POPUP_REASON, rule: 'owner-popup' }; // refusal: owner-popup
  if (!p.transcript || process.env.RAVENSEAT_OWNER_FIRST === 'off') return null;
  const { ownerPending, isQueueStep, isQueueAgent, ackReason, ackMode } = require('./lib/clients/claude/ownerPending.js');
  const input = p.tool.input || {};
  let step = null;
  // ownerFirst.enabled off: no queue step is held (OWNER-ACK keeps its own setting).
  if (!onOff(cfg?.ownerFirst?.enabled, true)) step = null;
  else if (p.tool.name === 'Agent' || p.tool.name === 'Task') step = isQueueAgent(input.subagent_type) ? { name: `Starting ${input.subagent_type}`, hard: false } : null;
  else if (p.tool.name === 'Bash' || p.tool.name === 'PowerShell') step = stepOf(input.command, isQueueStep, p.tool.name === 'PowerShell');
  const ack = ownerAckStrict(cfg, ackMode);
  if (!step && !ack) return null;
  const state = ownerPending(readTail(p.transcript));
  if (!state.pending) return null;
  // The message that has come in is the push order itself, or the override word for this held push: the push is the answer to
  // it. The push guard still judges the word.
  if (step?.hard && !state.waiting && (isOrder(state.text, cfg) || isOverride(p, state.text, project, cfg))) step = null;
  // OWNER-FIRST-SOFT-1 (owner 17.12, design B), LOCK-GUARD-1: a push waits for the answer; every other step runs with a
  // note to answer the owner first in this message. Any other tool call waits only for a receipt (OWNER-ACK), and only for a message that has come in: one
  // still waiting in the input queue arrives after this tool call.
  // GUARD-LOG-2: the rule is the step held back as a word ("approve", "resolve", "push"), for the guard row.
  // LOCK-GUARD-1: only a push (step.hard) is held; a stop word adds its line to the note (refusalRegistry.js
  // owner-first-push is the one hold left here).
  if (step) {
    const stop = stopWordIn(state.text);
    if (step.hard) {
      const reason = stop ? `${stopLine(stop)} ${stepReason(state, step.name)}` : stepReason(state, step.name);
      return { reason, rule: require('./lib/guardLog.js').ownerFirstRule(step.name) }; // refusal: owner-first-push
    }
    NOTES.set(p, softNote(state, step.name, stop));
    if (!ack) return null;
  }
  if (!ack || state.waiting) return null;
  // The receipt is written in the same assistant message as this tool call, and Claude Code flushes that text line to
  // the transcript only after PreToolUse (11.12: a 600 ms wait and a 2 s poll both still denied, FR-86). So the
  // transcript cannot show the receipt yet, and waiting cannot fix it: OWNER-ACK denies once per owner message (the
  // reminder), and the next call for the same message passes. The mark is per transcript, in the temp folder.
  const mark = ackMark(p.transcript);
  if (readMark(mark) === String(state.at)) return null;
  // U3 (audit 12.12 P0-2.4): without a mark every call for this message would be denied again, a loop with no way out.
  // An unwritable temp folder fails open with one line on stderr.
  if (!writeMark(mark, String(state.at))) {
    process.stderr.write(`hook-owner-first: cannot write the receipt mark in ${path.dirname(mark)}; OWNER-ACK lets the call through\n`);
    return null;
  }
  // LOCK-GUARD-1 (owner 17.12): the receipt reminder is a note once per owner message, never a deny the next call
  // must retry (a tick). The call runs.
  const ackNote = ackReason(state, p.tool.name).replace(/^OWNER ACK:/, 'OWNER ACK (note, this call runs):').replace(', just repeat the call', '');
  NOTES.set(p, [NOTES.get(p), ackNote].filter(Boolean).join(' '));
  return null;
}

/** OWNERFIRST-NAME-1: how much of the waiting owner message the refusal quotes in its own line. */
const EXCERPT_CHARS = 80;

/**
 * Secret-looking values in transcript text replaced with [REDACTED:<rule>] (lib/askBundle.js redact, the rule set the
 * owner-question bundle uses). A redaction that throws gives a placeholder, never the raw text. `redact`: a test's
 * failing redactor. (lib/compactRestore.js has a private twin with another placeholder; neither is exported, and the
 * placeholders say different things in different places, so they stay apart.)
 */
export function redacted(text, redact = (t) => require('./lib/askBundle.js').redact(t).text) {
  try {
    return redact(String(text ?? ''));
  } catch {
    return '[message not shown]'; // error-ignored: no raw text when the redaction fails
  }
}

/**
 * OWNERFIRST-NAME-1 (17.12 01:21: 4 refusals in 10 s that did not say which message waited): the OWNER-FIRST refusal
 * with the owner's text redacted, plus one line naming the waiting message (its time and first 80 characters) and the
 * hint to answer it before the rerun. The line goes before the default line, which stays last. `deps`: a test's
 * denyReason, last line or redactor (cicd-RV55); the hook passes none.
 */
export function stepReason(state, step, deps = {}) {
  const OP = require('./lib/clients/claude/ownerPending.js');
  const denyReason = deps.denyReason ?? OP.denyReason;
  const OWNER_FIRST_LINE = deps.ownerFirstLine ?? OP.OWNER_FIRST_LINE;
  const text = deps.redact ? redacted(state.text, deps.redact) : redacted(state.text);
  const base = denyReason({ ...state, text }, step);
  const flat = text.replace(/\s+/g, ' ').trim();
  const excerpt = flat.length > EXCERPT_CHARS ? `${flat.slice(0, EXCERPT_CHARS)}...` : flat;
  const line = `Waiting owner message (${state.at || 'time unknown'}): "${excerpt}"; answer it in text first, then rerun.`;
  if (OWNER_FIRST_LINE && base.endsWith(OWNER_FIRST_LINE)) return `${base.slice(0, -OWNER_FIRST_LINE.length)}${line} ${OWNER_FIRST_LINE}`;
  return `${base} ${line}`;
}

function main(raw) {
  // The payload and the transcript through the Claude Code adapter (lib/clients/claude: hookInput.js, ownerPending.js).
  const H = require('./lib/clients/claude/hookInput.js');
  const p = H.read(JSON.parse(String(raw || '{}').replace(/^\uFEFF/, '')));
  const d = ownerFirstDeny(p);
  if (!d) {
    // OWNER-FIRST-SOFT-1: a routine step (an Agent start here) runs with the note to answer the owner first.
    const note = ownerFirstNote(p, { lineNotes: false });
    if (note) process.stdout.write(JSON.stringify(H.context('PreToolUse', note)));
    return;
  }
  // GUARD-LOG-2: one guard-deny row (lib/guardLog.js, guardLog.enabled): owner-first with the step, or owner-ack (the
  // row names it from the rule), never the command. The push guard writes the same row for a shell call (HOOK-MERGE-1).
  try {
    const GL = require('./lib/guardLog.js');
    GL.recordHook({ guard: 'owner-first', rule: d.rule, decision: 'deny', input: p, ms: GL.elapsedMs() });
  } catch {
    // error-ignored: the decision stands without its row
  }
  process.stdout.write(JSON.stringify(H.deny('PreToolUse', d.reason))); // refusal-emit: ownerFirstDeny's reason
}

/** The mark file of one transcript: which owner message OWNER-ACK has denied once already. */
function ackMark(transcript) {
  const id = require('node:crypto').createHash('sha1').update(path.resolve(transcript).toLowerCase()).digest('hex').slice(0, 16);
  return path.join(require('node:os').tmpdir(), `ravenseat-owner-ack-${id}`);
}

function readMark(file) {
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    // error-ignored: no mark yet
    return null;
  }
}

/** Writes the mark; false when it cannot be written (the caller then fails open). */
function writeMark(file, value) {
  try {
    fs.writeFileSync(file, value);
    return readMark(file) === value;
  } catch {
    return false;
  }
}

/** True when this file is the process's own script (not imported by the push guard or a test). */
function runAsHook() {
  try {
    const self = fileURLToPath(import.meta.url);
    const arg = process.argv[1] ? fs.realpathSync(path.resolve(process.argv[1])) : '';
    return path.resolve(arg).toLowerCase() === fs.realpathSync(self).toLowerCase();
  } catch {
    return false; // error-ignored: not sure, so no stdin read (an import never runs the hook)
  }
}

if (runAsHook()) {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (c) => (raw += c));
  process.stdin.on('end', () => {
    try {
      main(raw);
    } catch (e) {
      process.stderr.write(`hook-owner-first: ${e && e.message} (no decision)\n`);
    }
    // exitCode, not exit(): a piped stdout on Windows is written asynchronously, and exit() can cut the decision off.
    process.exitCode = 0;
  });
}
