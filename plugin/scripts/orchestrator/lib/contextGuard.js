// =============================================================
// contextGuard.js: pure logic for the context guard (hook-context.mjs and hook-after-compact.mjs).
// See docs/orchestration.md.
//
// The thresholds (tokens, overridable with environment variables):
//   - NOTICE 250k (CONTEXT_WARNING): a short silent reminder to the model, all sessions; nothing for the owner (FR-14).
//   - STOP 400k (CONTEXT_STOP): the message is stopped (decision: block) in sessions that are NOT the active orchestrator,
//     but only when contextGuard.blockOtherChats is true in queue.config.json (CONTEXT_BLOCK_OTHERS=1/0 overrides).
//     Default off: the owner's own chats get the notice, never a block.
//   - WIND_DOWN 350k (CONTEXT_WIND_DOWN): the active orchestrator goes into wind-down. The hook sets `windDown` in the
//     orchestrator cursor (<dataFolder>/orchestrator.json); `queue.mjs next/start/fill` then refuse (exit 6), while receive,
//     review, fix rounds, merge and `set done` work as before. The message is "compact now".
//   - STOP_ORCHESTRATOR 550k (CONTEXT_STOP_ORCHESTRATOR): hard stop for the orchestrator too.
//   - COMPACT 280k (CONTEXT_COMPACT): the active orchestrator gets a suggestion to compact (plain /compact in
//     COMPACT_COMMAND that the owner pastes; the PreCompact hook adds the focus, COMPACT_FOCUS). Compaction is the default: there is no fixed limit
//     on the number of compactions, and the cycle starts again after each compaction. WIND_DOWN and STOP_ORCHESTRATOR are
//     the emergency brake when the owner has not compacted. After a compaction hook-after-compact.mjs adds the queue state and
//     a resume instruction again (afterCompactText) and lifts the wind-down for the session (withoutWindDown). A new session
//     (/queue in a new window) is only a last resort (the session has hung or is broken).
//   - Mode: `queue.mjs compact auto|manual` sets limits.autocompact in queue.json (compactMode). Manual: a notice
//     with a ready /compact line. Auto: Claude Code compacts by itself (autoCompactEnabled on, window 300k), and the queue
//     resumes automatically; the line is only a fallback. The mode is shown in the hook messages and on the board.
//   - The handover is <dataFolder>/handover.json (owner rules and short-lived notes, `handover rule|note`) plus the last
//     round built from queue.json; the free-text note handover-ongoing.md is retired (HANDOVER-LOG-RETIRE-1), so no
//     message here asks the orchestrator to keep a note updated.
// "continue:" at the start of the message always gets through.
//
// System messages are NEVER stopped by these limits (lib/reportJoin.js holds a reviewer report until the last one of its
// round is in, REPORT-JOIN-1): Claude Code runs the UserPromptSubmit hook also for messages queued without
// the owner writing them, namely <task-notification> (background agent done) and <agent-message> (SubagentHandback).
// If they are stopped ("UserPromptSubmit operation blocked by hook" in the transcript), delivered tracks never reach the
// model, and the queue freezes. See the hook-context.mjs header.
//
// Who is the orchestrator? The cursor only has a free session name, and queue.mjs does not know which Claude Code session
// calls it. The hook, however, gets the session_id and the transcript. The rule (orchestratorBinding): the session that LAST ran an
// orchestrator call (`queue.mjs orchestrator pulse`, `queue.mjs start`, `queue.mjs fill`, seen in its own transcript), while the
// cursor is active, is the orchestrator. The hook then binds the cursor to the session (session_id = session_id, session_id_time =
// time of the call). If another session takes over (newer call), the binding moves and a wind-down that belonged to the previous
// session is reset. `queue.mjs orchestrator pulse --session "<new name>"` also resets (queueLogic.newCursor), and names the
// session it replaced, which then needs a newer call of its own to come back (`replaced`). `orchestrator stop` removes the cursor.
// No I/O here; tested in lib/__tests__/contextGuard.test.ts.
// =============================================================
'use strict';

// queueLogic.js is required inside orchestratorBinding, not here: the track hooks (hook-track-context.mjs on every tool
// call, hook-track-end.mjs) load this module but never bind, and the facade costs some 35 modules and 70 ms per node
// start (review 2026-11-11, E1; lib/__tests__/hookWeight.test.ts).
const { CLI_PATTERN } = require('./productNames.js');

// The client adapter (0w W2b1): the transcript rows (its entries) and the hook answers (its hooks) are
// its format. Asked on first use; the registry loads only the part asked for (hookWeight.test.ts).
// HN-3b (form P, plans/host-neutral-2026-12.md): every reader and answer builder here also takes the adapter as a
// `client` option, so a Codex or Antigravity bridge passes its own; the Claude hooks pass none and get this default.
// HN-10 (round 2, review M1): the default is the hook surface client (lib/clients/hookSurface.js hookClient), never the
// host, so a Claude hook reads its own payload under any host; entriesOf and hooksOf below read a partial one as "none".
const defaultClient = () => require('./clients/hookSurface.js').hookClient();
// AUDIT-1812E-AFTER-1: a client without a transcript reader or hook answers (Codex, Antigravity today) skips cleanly:
// the readers give their empty answer, the answer builders their plain form, instead of a TypeError in a hook.
const entriesOf = (client) => (client?.entries && typeof client.entries.parse === 'function' ? client.entries : null);
// HOST-AUDIT-FIX-1: the declared capability decides, not the function: Antigravity has a hooks.block that throws outside Stop.
const hooksOf = (client) => (client?.capabilities?.hooks === true ? (client.hooks ?? null) : null);

const STANDARD = Object.freeze({
  notice: 250_000,
  stop: 400_000,
  windDown: 350_000,
  stopOrchestrator: 550_000,
  compact: 280_000,
});

/**
 * Block chats that are not the orchestrator at STOP? contextGuard.blockOtherChats in queue.config.json (default false: a
 * notice only); CONTEXT_BLOCK_OTHERS=1 or 0 overrides. Without a config: false.
 */
function blockOthers(env = {}) {
  const v = env.CONTEXT_BLOCK_OTHERS;
  if (v === '1' || v === 'true') return true;
  if (v === '0' || v === 'false') return false;
  try {
    return require('./queueConfig.js').config().contextGuard?.blockOtherChats === true;
  } catch {
    return false;
  }
}

/**
 * The orchestrator's wind-down and hard stop from queue.config.json: contextGuard.windDownK and
 * contextGuard.stopOrchestratorK in thousand tokens, 0 = off (Infinity: never reached). Anything else: the default.
 * Friction: the wind-down refuses start, fill and next, and the stop blocks the owner's message; both are on by default
 * (today's behavior) because a turn past them costs about three times one after a compaction.
 */
function orchestratorLimit(cfg, key, std) {
  const v = cfg?.contextGuard?.[key];
  if (v === 0) return Infinity;
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v * 1000 : std;
}

/** queue.config.json for limits(), or {} when there is none (never throws). */
function configOrEmpty() {
  try {
    return require('./queueConfig.js').config();
  } catch {
    return {};
  }
}

/**
 * The thresholds, with overrides from the environment variables (invalid or empty values give the default). The
 * variables win over the setting (cfg, default queue.config.json) for the wind-down and the orchestrator stop.
 */
function limits(env = {}, cfg = undefined) {
  const counts = (v, std) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : std;
  };
  const own = cfg === undefined ? configOrEmpty() : cfg;
  // No limit on the number of compactions; compaction is the default regardless of count.
  return {
    notice: counts(env.CONTEXT_WARNING, STANDARD.notice),
    stop: counts(env.CONTEXT_STOP, STANDARD.stop),
    windDown: counts(env.CONTEXT_WIND_DOWN, orchestratorLimit(own, 'windDownK', STANDARD.windDown)),
    stopOrchestrator: counts(
      env.CONTEXT_STOP_ORCHESTRATOR,
      orchestratorLimit(own, 'stopOrchestratorK', STANDARD.stopOrchestrator),
    ),
    compact: counts(env.CONTEXT_COMPACT, STANDARD.compact),
    blockOthers: blockOthers(env),
  };
}

/** Messages Claude Code queues by itself (agent done, hand-back): these limits never stop them. */
const SYSTEM_MESSAGE = /^\s*<(task-notification|agent-message|teammate-message)\b/;
function isSystemMessage(prompt) {
  return SYSTEM_MESSAGE.test(String(prompt ?? ''));
}

/** "continue:" at the start of the message: the owner sends it anyway. */
function isOverridden(prompt) {
  return /^\s*continue:/i.test(String(prompt ?? ''));
}

/**
 * Commands only the orchestrator runs (they pulse the cursor). `queue.mjs cloud start` and `set` do not count.
 * HANDOVER-PRUNE-1 (verify-A item 1): pulse-check, receive, resume and triage pulse the cursor too, so they bind.
 * UPGRADE-FIX-1: `fill --only-rounds` and `pulse-check --stale` never pulse it, so they do not count. Of triage only the
 * forms that record something do: --verdict, --plan and --auto --execute.
 */
const ORCHESTRATOR_CALLS = new RegExp(
  `(?:queue\\.mjs["']?|(?:${CLI_PATTERN})\\.mjs["']?|(?:^|[\\s;&|(])(?:${CLI_PATTERN})(?:\\.cmd)?)\\s+(?:queue\\s+)?(?:orchestrator\\s+pulse|pulse-check(?![^\\n;&|]*\\s--stale\\b)|start|fill(?![^\\n;&|]*\\s--only-rounds\\b)|receive|resume|triage(?=[^\\n;&|]*\\s--(?:verdict|plan|execute)\\b))\\b`,
);
const MENTIONS_CLI = new RegExp(`\\b(?:${CLI_PATTERN})\\b`);

/**
 * The time (ms) of the last orchestrator call in the transcript text (JSONL, often just the tail), or null.
 * A call is a tool_use from the assistant with an `input.command` that matches ORCHESTRATOR_CALLS.
 * @param {string} text @param {{ client?: object }} [o] the adapter (default: the default client)
 */
function lastOrchestratorCall(text, { client = defaultClient() } = {}) {
  const E = entriesOf(client);
  if (!E) return null;
  const lines = String(text ?? '').split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (!(l.includes('queue.mjs') || MENTIONS_CLI.test(l)) || !l.includes(E.MARK.toolUse)) continue;
    const o = E.parse(l);
    if (o === undefined) continue; // the first line of the tail may be cut
    const e = E.entry(o);
    if (e.kind !== 'assistant' || !e.parts) continue;
    const match = e.tools.some((c) => ORCHESTRATOR_CALLS.test(String(c?.input?.command ?? '')));
    if (!match) continue;
    if (e.at !== null) return e.at;
  }
  return null;
}

/**
 * Is this session the active orchestrator, and must the cursor be bound again?
 * @param {{ cursor: object|null, sessionId: string|null, lastCall: number|null, now?: number }} input
 * @returns {{ orchestrator: boolean, cursor: object|null, changed: boolean }}
 *   `cursor` is the (possibly updated) cursor; `changed` = the hook should write it.
 */
function orchestratorBinding({ cursor, sessionId, lastCall, now = Date.now() }) {
  const no = { orchestrator: false, cursor, changed: false };
  if (!cursor || !sessionId) return no;
  const { orchestratorStatus, ORCHESTRATOR_EXPIRY_MS } = require('./queueLogic.js');
  if (!orchestratorStatus(cursor, now).active) return no;
  const time = cursor.session_id_time ?? Number.NEGATIVE_INFINITY;
  const freshCall = lastCall != null && now - lastCall <= ORCHESTRATOR_EXPIRY_MS;
  if (cursor.session_id === sessionId) {
    if (freshCall && lastCall > time)
      return { orchestrator: true, cursor: { ...cursor, session_id_time: lastCall }, changed: true };
    return { orchestrator: true, cursor, changed: false };
  }
  // HANDOVER-PRUNE-1 (verify-A 1b): a cursor with no bound session (after a reset: expiry or a new --session name) binds
  // on any fresh call, also one made just before the reset wrote session_id_time; a newer caller still takes it over.
  if (!freshCall || (cursor.session_id && lastCall < time)) return no;
  // UPGRADE-FIX-1: a session replaced by an explicit takeover (commits.js newCursor) needs a call newer than that takeover.
  const { replaced, ...rest } = cursor;
  const others = (Array.isArray(replaced) ? replaced : []).filter((r) => r?.session_id !== sessionId || !(lastCall > r.at));
  if (others.some((r) => r?.session_id === sessionId)) return no;
  // This session has made a newer orchestrator call than the bound one: it has taken over.
  const fresh = { ...rest, session_id: sessionId, session_id_time: lastCall, ...(others.length ? { replaced: others } : {}) };
  if (fresh.windDown && fresh.windDown.session_id !== sessionId) delete fresh.windDown;
  return { orchestrator: true, cursor: fresh, changed: true };
}

/** Is the cursor in wind-down for exactly this session? */
function inWindDown(cursor, sessionId) {
  return Boolean(cursor?.windDown && cursor.windDown.session_id === sessionId);
}

/**
 * The number of compactions (/compact, manual and automatic) in the session's transcript text: rows with
 * `type: "system"` and `subtype: "compact_boundary"`. Claude Code writes one such row in the same JSONL file (same
 * session_id) each time the session is compacted. Each candidate line is parsed, so text that only QUOTES the field (e.g. a
 * mission in a user message, where the quotes are escaped) is not counted.
 * @param {string} text @param {{ client?: object }} [o] the adapter (default: the default client)
 */
function countCompactions(text, { client = defaultClient() } = {}) {
  const E = entriesOf(client);
  if (!E) return 0;
  let count = 0;
  for (const l of String(text ?? '').split('\n')) {
    if (!l.includes(E.MARK.compaction)) continue;
    const o = E.parse(l);
    // A cut or broken line is not counted.
    if (o !== undefined && E.entry(o).compaction) count++;
  }
  return count;
}

/**
 * HANDOVER-LOG-RETIRE-1: what the hook messages ask the orchestrator to save before a compaction. The queue state and
 * the last round come back from queue.json by themselves, so only what queue.json cannot show is saved, in
 * handover.json.
 */
function handoverSave() {
  const ravenseat = require('./projectRoot.js').cliCommand();
  return (
    `Save a new owner instruction to remember with \`${ravenseat} handover rule "<text>"\` and a short-lived item queue.json ` +
    `cannot show (scratchpad path, a promise to the owner) with \`${ravenseat} handover note "<text>" --until <date>\` ` +
    '(handover.json)'
  );
}

/**
 * The line the owner pastes (the model cannot run /compact itself). Plain: the PreCompact hook adds COMPACT_FOCUS, a
 * typed focus would replace it, and the queue state comes back after compaction through SessionStart (afterCompactText).
 */
const COMPACT_COMMAND = '/compact';

/**
 * How the owner turns Claude Code's own compaction on and off. Two separate settings: autoCompactEnabled (on/off,
 * default on) and the window (autoCompactWindow, which ravenseat setup --settings sets to 300000; /autocompact 300k sets the same
 * window for the current model). "/autocompact auto" only resets the window to the model's own; it does not turn
 * compaction off. /config does not open in the desktop app, so the settings file line is given too.
 */
const AUTOCOMPACT_ON = '/config autoCompactEnabled=true, then /autocompact 300k';
const AUTOCOMPACT_OFF = '/config autoCompactEnabled=false';
const AUTOCOMPACT_FILE = '"autoCompactEnabled": false in .claude/settings.local.json';

/** Compaction mode from the queue file: limits.autocompact = true gives 'auto', everything else 'manual' (default). */
function compactMode(queue) {
  return queue?.limits?.autocompact === false ? 'manual' : 'auto';
}

/** The mode in plain language, as it appears in the messages. */
function modeText(mode) {
  return mode === 'auto'
    ? 'automatic compaction (ravenseat compact manual turns it off)'
    : 'manual compaction (ravenseat compact auto turns on automatic)';
}

/**
 * The compaction focus (owner decision 02.12.2026): one fixed, general text for every compaction in every session.
 * The PreCompact hook (hook-after-compact.mjs) writes it to stdout, and Claude Code adds it to the summary instruction,
 * also on automatic compaction. Fixed and worded for "the user", since the hook cannot tell a subagent from a main
 * session. It names only what the default summary tends to lose; CLAUDE.md, memory and the queue state come back
 * from disk after compaction (SessionStart compact), so they are only kept as a path. About 330 tokens.
 * BASE-CONTEXT-1: a length target, since the summary had grown from 13k to 51k characters in a few days, with old user
 * messages word for word as its largest section, and every turn after the compaction pays for it.
 * BIND-KEEP-1: no queue loop in the summary; three summaries on 26.12 carried a wrong one forward.
 */
const COMPACT_FOCUS = [
  'Compaction focus. Write a summary of at most about 25,000 characters. Beyond the usual summary, keep:',
  '1. Instructions, decisions and rejections the user gave in this conversation, in their own words, unless already in CLAUDE.md or memory.',
  '2. Work still running or waiting: id, worktree, branch, last commit sha, and what it waits on (including a permission prompt).',
  '3. Done versus verified: which tests or checks ran on which sha, with the result; known flaky ones.',
  '4. Changes not committed, not pushed or not merged.',
  '5. Your last message to the user and any open question, with your recommendation.',
  '6. Session state (branch, failing tests, worktrees) stays in the project files, never in memory.',
  'To meet the length, shorten first: old user messages to one line each (the newest stay verbatim), finished tasks to one line each, and error lessons already in memory or a file to a path.',
  'Never drop a decision in force, a standing instruction, a rejection, an open question or running work to meet the length.',
  'Shorten to a path or one line: file contents, tool output, dead ends, and anything re-read from disk after compaction (CLAUDE.md, memory, handover.json, queue file).',
  'Do not restate the queue loop or its commands: the resume text after the compaction adds them.',
].join('\n');

/**
 * What the PreCompact hook prints: the focus, or '' when the user typed their own /compact <focus>
 * (custom_instructions not blank) or compact.focus is off.
 */
function compactFocus({ customInstructions, on }) {
  if (!on) return '';
  if (typeof customInstructions === 'string' && customInstructions.trim() !== '') return '';
  return COMPACT_FOCUS;
}

/**
 * What the hook should do.
 * @param {{ n: number|null, prompt: string, orchestrator: boolean, inWindDown?: boolean, g?: object }} input
 *   (a `compactions` field is accepted, but no longer affects the decision; the count is only shown in the messages)
 * @returns {{ action: 'none'|'notice'|'compact'|'windDown'|'stop', setWindDown: boolean, limit?: number }}
 *
 * Orchestrator: from COMPACT (280k) /compact is suggested, again after each compaction (no
 * fixed limit that triggers rotation). WIND_DOWN (350k) and STOP_ORCHESTRATOR (550k) are the emergency brake when the owner does not compact.
 */
function assess({ n, prompt, orchestrator, inWindDown: already = false, g = limits() }) {
  const none = { action: 'none', setWindDown: false };
  if (n == null || !Number.isFinite(n)) return none;
  const canStopped = !isSystemMessage(prompt) && !isOverridden(prompt);
  if (orchestrator) {
    const setWindDown = n >= g.windDown && !already;
    if (n >= g.stopOrchestrator && canStopped)
      return { action: 'stop', setWindDown, limit: g.stopOrchestrator };
    if (n >= g.windDown) return { action: 'windDown', setWindDown };
    if (n >= g.compact) return { action: 'compact', setWindDown: false };
    if (n >= g.notice) return { action: 'notice', setWindDown: false };
    return none;
  }
  // Other chats: the block is opt-in (g.blockOthers); without it they keep getting the notice.
  if (n >= g.stop && canStopped && g.blockOthers)
    return { action: 'stop', setWindDown: false, limit: g.stop };
  if (n >= g.notice) return { action: 'notice', setWindDown: false };
  return none;
}

/** The cursor with the wind-down flag set for the session. */
function withWindDown(cursor, { sessionId, n, now = Date.now() }) {
  return {
    ...cursor,
    windDown: { from: new Date(now).toISOString(), context: n ?? null, session_id: sessionId },
  };
}

// A limit switched off (Infinity, contextGuard.windDownK or stopOrchestratorK 0) reads "off" in the messages.
const k = (n) => (Number.isFinite(n) ? `${Math.round(n / 1000)}k` : 'off');

/** The UserPromptSubmit answer's context part, built by the client adapter (its hooks.context). */
const promptContext = (text, client = defaultClient()) => hooksOf(client)?.context('UserPromptSubmit', text) ?? {};
/** The owner message and the block of an answer, built by the client adapter (its hooks, 0w W3). */
const ownerMessage = (text, client = defaultClient()) => hooksOf(client)?.message(text) ?? {};
/** A client without hook answers cannot block through a hook: the answer still says so (decision block, the reason). */
const block = (reason, client = defaultClient()) => hooksOf(client)?.block(reason) ?? { decision: 'block', reason };

/**
 * Hook output (the object written as JSON to stdout), or null for no output.
 * @param {{ action: string, setWindDown: boolean, limit?: number }} b from assess()
 * @param {{ n: number, orchestrator: boolean, g?: object, now?: number, compactions?: number,
 *   mode?: 'auto'|'manual' }} context  `mode` = compactMode(queue.json), default manual.
 *
 * Compaction is the default. The orchestrator is never asked to rotate; a new session is only mentioned as a last resort (the
 * session has hung or is broken). Other sessions (tracks, the owner's own) get a new session as before.
 */
/**
 * IN-20 FL-7: with automatic compaction the orchestrator says nothing about it to the owner (the owner's own calm flow:
 * compaction is never mentioned). Friction: none; it removes owner text and costs a few tokens of context once per
 * notice. It follows the compact mode (`ravenseat compact auto|manual`), so it has no setting of its own.
 */
const AUTO_SILENT =
  'Automatic compaction: say nothing to the owner about it, context size, the handover or a new session; ' +
  'just go on with the work. The one exception is the "Clear window:" line after a push: the owner asked for that ' +
  'offer (17.12), the hook shows it to them, and you may repeat it in one line.';

/** The answer builders of one adapter (HN-3b, form P). */
const answersOf = (client) => ({
  ownerMessage: (text) => ownerMessage(text, client),
  promptContext: (text) => promptContext(text, client),
  block: (reason) => block(reason, client),
});

/** hookOutput above; `client` is the adapter whose hook answers are built (default: the default client). */
function hookOutput(b, { client = defaultClient(), ...context }) {
  return hookOutputWith(b, context, answersOf(client));
}

// The builders come in as parameters with the module helpers' names, so the text below reads as before.
function hookOutputWith(b, { n, orchestrator, g = limits(), compactions = 0, mode = 'manual' }, { ownerMessage, promptContext, block }) {
  if (b.action === 'none') return null;
  const auto = mode === 'auto';
  const save = handoverSave();
  const lastResort =
    'A new session (/queue in a new window) is only a last resort if the session has hung or is broken.';
  if (b.action === 'compact') {
    const nr = compactions + 1;
    return {
      ...ownerMessage(
        auto
          ? `Context about ${k(n)} tokens. Mode: ${modeText(mode)}. Claude Code compacts the orchestrator session by ` +
            `itself (compaction no. ${nr} in the session), and the queue resumes automatically afterwards. If it has not happened by ` +
            `about ${k(g.windDown)}, paste:\n${COMPACT_COMMAND}`
          : `Context about ${k(n)} tokens: time to compact the orchestrator session (compaction no. ${nr} in the session; ` +
            `mode: ${modeText(mode)}). When the model has finished the step it is on, paste:\n` +
            `${COMPACT_COMMAND}\nRunning agents are kept. Emergency brake (wind-down) at ${k(g.windDown)}.`,
      ),
      ...promptContext(
        auto
          ? `[hook-context] COMPACT (about ${k(n)} tokens, mode automatic): Claude Code compacts the session by ` +
            `itself. ${save}; the active tracks and the last round come back from queue.json. Continue normal ` +
            `work; after the compaction hook-after-compact.mjs gives a resume instruction. ${AUTO_SILENT}`
          : `[hook-context] COMPACT (about ${k(n)} tokens, mode manual): the owner has been asked to compact the session with ` +
            `/compact (you cannot run /compact yourself). ${save}. Finish the step you are on (receive, merge, set done) and do not start long new ` +
            'operations midway. After the compaction hook-after-compact.mjs adds the queue state and a ' +
            'resume instruction. No wind-down; running agents still report to this session.',
      ),
    };
  }
  if (b.action === 'stop') {
    return block(
      orchestrator
        ? `The conversation is at about ${k(n)} tokens (stop at ${k(b.limit ?? g.stopOrchestrator)}). Each message now costs ` +
          'almost three times as much as after a compaction. Compact the orchestrator session now with the line below ' +
          `(it keeps the running agents). ${lastResort} To send the message anyway, for example to ask for ` +
          `a handover rule, start it with "continue:".\n${COMPACT_COMMAND}`
        : `The conversation is at about ${k(n)} tokens (stop at ${k(b.limit ?? g.stop)}). Each message now costs ` +
          'almost three times as much as after a compaction. Compact the chat now with the line below; the project ' +
          'state lives outside the chat and the compaction keeps the open work. To send the message anyway, start it ' +
          `with "continue:".\n${COMPACT_COMMAND}`,
    );
  }
  if (b.action === 'windDown') {
    const fresh = b.setWindDown;
    return {
      ...ownerMessage(
        `Context about ${k(n)} tokens: the orchestrator is in WIND_DOWN (emergency brake from ${k(g.windDown)}, hard stop ` +
          `at ${k(g.stopOrchestrator)}; mode: ${modeText(mode)}). No new tasks are started; started ones are finished. ` +
          `Compact now: when the model has finished the step it is on, paste:\n${COMPACT_COMMAND}\n` +
          `The wind-down is lifted by itself after the compaction. ${lastResort}`,
      ),
      ...promptContext(
        fresh
          ? `[hook-context] WIND_DOWN (about ${k(n)} tokens). From now on: start NO new tasks (ravenseat next/start/fill ` +
            'refuses with exit 6). Allowed: receive delivered tracks (receive), review, fix rounds for already started ' +
            `tasks, merge, db push/deploy for what is merged, set done, resolve. ${save}, ` +
            'and ask the owner to compact now with the /compact line. ' +
            `The wind-down is lifted after the compaction. Hard stop at ${k(g.stopOrchestrator)}.`
          : `[hook-context] Wind-down in progress (about ${k(n)} tokens, hard stop at ${k(g.stopOrchestrator)}): no new ones ` +
            'start; finish receive, review and merge, keep answers short. ' +
            'The wind-down is lifted once the owner has compacted.',
      ),
    };
  }
  // IN-20 FL-7: the orchestrator in auto mode: no owner text, only the model's reminder to stay short and silent.
  // HANDOVER-LOG-RETIRE-1: no note to keep updated; an owner instruction goes to handover.json when it is given.
  if (orchestrator && auto)
    return promptContext(
      `[hook-context] The conversation is at about ${k(n)} tokens. Keep answers short. ${AUTO_SILENT}`,
    );
  // FR-14 (owner 05.12): the notice level shows the owner nothing in any session, orchestrator or not, auto or manual.
  // Friction it removes: a "Context about N tokens" line in every long chat, also for external users, about something
  // Claude Code handles by itself (it compacts, and the project state lives outside the chat). Justified default: a
  // notice stops nothing, so it needs no owner attention; it costs only the short model hint below, so no setting.
  // Real stops (COMPACT, WIND_DOWN, a configured hard stop) keep their owner messages above.
  // 04.12 (owner): compact, never rotate, in every session, so the model is told not to offer a new session.
  return promptContext(
    `[hook-context] The conversation is at about ${k(n)} tokens. Keep answers short` +
      (orchestrator
        ? '.'
        : '. Do not suggest a new session or a handover note to the owner: the chat is compacted when it fills up ' +
          '(the project state lives outside the chat), so just finish the step you are on.'),
  );
}

/**
 * Should hook-after-compact.mjs add the queue state again? Only when the cursor is bound to exactly this session and the
 * hook does not run inside a subagent: a subagent (a track) shares its parent's session_id and carries agent_id
 * (facts.js hook.commonInput), so without the agent check a track would get the orchestrator's resume and lift its
 * wind-down (V3, P0-6).
 */
function afterCompactBound({ cursor, sessionId, agentId = null }) {
  if (agentId) return false;
  return Boolean(sessionId && cursor?.session_id && cursor.session_id === sessionId);
}

/**
 * BIND-KEEP-1: afterCompactBound, and when the marker does not name this session, the rule hook-context.mjs uses on a
 * message (orchestratorBinding with the last orchestrator call in the session's own transcript). After over 2 h idle the
 * next queue command drops the id from the expired marker (commits.js newCursor), and a compaction before the next
 * message then found no binding. One step stricter than on a message: on a marker without an id, the call must be newer
 * than the marker's last update before the reset (reset_from), so a session another one replaced never gets the role back
 * by compacting. A subagent or a track session never binds here. A transcript that cannot be read: unbound.
 * @param {{ cursor: object|null, sessionId: string|null, agentId?: string|null, isTrack?: () => boolean,
 *   readTail: () => string, now?: number }} input
 * @returns {{ bound: boolean, cursor: object|null, changed: boolean }} `changed` = the hook should write the cursor.
 */
function afterCompactBinding({ cursor, sessionId, agentId = null, isTrack = () => false, readTail, now = Date.now() }) {
  if (afterCompactBound({ cursor, sessionId, agentId })) return { bound: true, cursor, changed: false };
  const no = { bound: false, cursor, changed: false };
  if (!cursor || !sessionId || agentId || isTrack()) return no;
  let lastCall;
  try {
    lastCall = lastOrchestratorCall(readTail());
  } catch {
    return no; // error-ignored: no proof of a call, so the answer for an unbound session
  }
  if (lastCall === null) return no;
  if (!cursor.session_id && lastCall <= (cursor.reset_from ?? cursor.session_id_time ?? Number.NEGATIVE_INFINITY)) return no;
  const { orchestrator, cursor: fresh, changed } = orchestratorBinding({ cursor, sessionId, lastCall, now });
  return { bound: orchestrator, cursor: fresh, changed };
}

/**
 * The cursor without the session's wind-down. The owner has compacted (the normal path): then queue.mjs
 * next/start/fill should work again, no matter how many times the session has been compacted. If the session passes WIND_DOWN again,
 * hook-context.mjs sets the wind-down again.
 */
function withoutWindDown(cursor, sessionId) {
  if (!inWindDown(cursor, sessionId)) return { cursor, changed: false };
  const fresh = { ...cursor };
  delete fresh.windDown;
  return { cursor: fresh, changed: true };
}

/**
 * CLEAR-WINDOW-2 (H1, H2): the PostToolUse run after a shell call. When the call pushed the base branch (clearWindow
 * isBasePush: `git push`, `git -C <path> push`, `git -c k=v push` ...) from a main session, record the push in
 * <folder>/clear-window.json and, when clearWindow.offerClear gives the offer line, return the hook answer: the line as
 * a systemMessage (the owner sees it) and as additionalContext (the model knows it was shown). Null otherwise. A
 * subagent (agentId) never records. Throws only on a write error (the hook fails open).
 * @param {{ command: unknown, output: unknown, base: string, agentId?: string|null, session?: string|null,
 *   transcript?: string|null, cwd?: string|null, bytes?: number|null, queue?: object|null, folder: string, now?: number }} input
 */
function afterPushClearWindow({ command, output, base, agentId = null, session = null, transcript = null, cwd = null, bytes = null, queue = null, folder, now = Date.now(), client = defaultClient() }) {
  if (agentId || typeof command !== 'string' || !folder) return null;
  const CW = require('./clearWindow.js');
  if (!CW.isBasePush({ command, output: CW.outputText(output), base })) return null;
  const line = CW.offerClear({ transcriptBytes: bytes, ...CW.workCounts(queue) });
  CW.recordPush(folder, { session, transcript, cwd, now, offered: Boolean(line) });
  if (!line) return null;
  return { ...ownerMessage(line, client), ...(hooksOf(client)?.context('PostToolUse', line) ?? {}) };
}

/**
 * CLEAR-WINDOW-2 (H3): after /clear in the clear window the fresh session (`to`) takes over the cursor the pushing
 * session (`from`) held, so it is the orchestrator at once instead of after the next pulse. Only when the cursor holds
 * `from`; the wind-down goes with the old session. Pure.
 * @returns {{ cursor: object|null, changed: boolean }}
 */
function rebindAfterClear(cursor, { from, to, now = Date.now() } = {}) {
  if (!cursor || typeof cursor !== 'object' || !from || !to || from === to || cursor.session_id !== from)
    return { cursor, changed: false };
  const fresh = { ...cursor, session_id: to, session_id_time: now };
  delete fresh.windDown;
  return { cursor: fresh, changed: true };
}

/**
 * CLEAR-WINDOW-2 (H3), the hook step: when the clear is bound (the cursor holds the pushing session `from`), re-bind it
 * to `to` and write it with `write(cursor)`. An unbound clear, nothing to change, or a write that throws keeps the old
 * cursor and gives rebound false (the next pulse binds the fresh session). Never throws.
 * @returns {{ cursor: object|null, rebound: boolean }}
 */
function applyClearRebind({ cursor, bound, from, to, now = Date.now(), write }) {
  if (!bound || typeof write !== 'function') return { cursor, rebound: false };
  const r = rebindAfterClear(cursor, { from, to, now });
  if (!r.changed) return { cursor, rebound: false };
  try {
    write(r.cursor);
  } catch {
    return { cursor, rebound: false }; // error-ignored: queue.mjs orchestrator pulse --session binds the fresh session
  }
  return { cursor: r.cursor, rebound: true };
}

/**
 * Cap for additionalContext after compaction (about 2.4k tokens). Under Claude Code's 10,000 characters per
 * additionalContext string (lib/clients/claude/facts.js hook.output), which cuts the rest silently, so every block the
 * hook adds goes inside this text and the queue view is trimmed first (V3, P0-5).
 */
const AFTER_COMPACT_MAX_DRAW = 9_500;
/** HANDOVER-PRUNE-1: hard limit of the handover block (lib/queueHandover.js BLOCK_MAX), reserved in the core. */
const AFTER_COMPACT_HANDOVER_MAX = 1_500;
/**
 * TOKEN-17: each part of the after-compact text has its own cap (characters). The core (stop or drain state, active
 * tasks, the next decision, the owner's last messages, the away rule, the resume instruction and the pointer to the full
 * state) is built first and never trimmed by the parts after it. The rest is shared in this order: orchestrator rules,
 * the U5 restore (shell and git bullets, snapshot), the other open questions (whole entries only), then the
 * queue view, which takes what is left up to its own cap (show, cicd-RV15: `ravenseat show` has the rest).
 */
const AFTER_COMPACT_CAPS = Object.freeze({
  show: 4_000,
  drain: 300,
  active: 700,
  decide: 400,
  owner: 1_200,
  away: 700,
  rescue: 600,
  rules: 3_000,
  restore: 2_200,
  questions: 2_000,
  questionText: 400,
  chat: 120,
  skill: 400,
  held: 900,
});

/** OUTPUT-REPEAT-1: how many steps the FOCUS line names after a compaction. */
const FOCUS_IDS = 5;

/**
 * Pure (OUTPUT-REPEAT-1): the queue view with its FOCUS line (lib/logic/ranking.js focusText) cut to the first five ids
 * and the count, since a long order with every title was most of the view. The rest and until part stays. `order` =
 * queue.focus.order ("task:A-1", "project:x"); no order, or no such line: the view as it is.
 */
function shortFocus(show, order) {
  const text = String(show ?? '');
  if (!Array.isArray(order) || !order.length) return text;
  const ids = order.slice(0, FOCUS_IDS).map((s) => String(s).slice(String(s).indexOf(':') + 1));
  const more = order.length - ids.length;
  return text.replace(
    /^(FOCUS(?: ".*?")?: )1 .*( · rest (?:fills free slots|waiting).*)$/m,
    (_, head, tail) => `${head}${ids.join(' → ')} (${more ? `+${more} more, ` : ''}${order.length} in all)${tail}`,
  );
}

// ---- OUTPUT-REPEAT-1: a large skill that is not Ravenseat's own, named once per session after a compaction -----------

/** A skill text over this many characters is named. */
const SKILL_NOTICE_CHARS = 20_000;
/** <data folder>/skill-notice.json: { "<session id>": { pos, said: ["<skill>"] } }, newest last. */
const SKILL_NOTICE_FILE = 'skill-notice.json';
const SKILL_NOTICE_SESSIONS = 20;

/** Is this skill Ravenseat's own? By its name ("ravenseat:queue") or its path ("plugin:ravenseat:queue"). */
function ownSkill(name, from) {
  return require('./productNames.js').PLUGIN_NAMES.some((n) => String(name).startsWith(`${n}:`) || String(from ?? '').startsWith(`plugin:${n}:`));
}

/**
 * Pure: the large foreign skills in transcript text, as [{ name, chars }]. A skill's text is in the row that loaded it
 * (`invokedSkill` beside the message), and again in the `invoked_skills` attachment after a compaction, which cuts it at
 * exactly 20,000 characters, so there a text of that length counts as over. A row that cannot be read is skipped.
 */
function largeForeignSkills(text) {
  const found = new Map();
  const add = (name, from, chars, over) => {
    if (typeof name !== 'string' || !name || !over || ownSkill(name, from)) return;
    found.set(name, Math.max(chars, found.get(name) ?? 0));
  };
  for (const line of String(text ?? '').split('\n')) {
    if (!line.includes('"invokedSkill"') && !line.includes('"invoked_skills"')) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue; // error-ignored: a half-written row
    }
    if (row?.invokedSkill && typeof row.invokedSkill === 'object') {
      const content = row.message?.content;
      const chars = typeof content === 'string' ? content.length : (Array.isArray(content) ? content : []).reduce((n, p) => n + (typeof p?.text === 'string' ? p.text.length : 0), 0);
      add(row.invokedSkill.name, row.invokedSkill.path, chars, chars > SKILL_NOTICE_CHARS);
    }
    if (row?.attachment?.type === 'invoked_skills' && Array.isArray(row.attachment.skills))
      for (const s of row.attachment.skills) {
        const chars = typeof s?.content === 'string' ? s.content.length : 0;
        add(s?.name, s?.path, chars, chars >= SKILL_NOTICE_CHARS);
      }
  }
  return [...found].map(([name, chars]) => ({ name, chars }));
}

/**
 * The notice for the large foreign skills this session loaded since the last time, or '' when there is none new. Reads
 * only the new part of the transcript, in pieces. Advice only: anything that fails gives no notice and no error. `save`
 * records what was said; the hook calls it after its output is written, so a notice nobody got comes again.
 * @param {{ transcript?: string|null, sessionId?: string|null, folder: string }} o
 * @returns {{ text: string, save: () => void }}
 */
function foreignSkillNotice({ transcript, sessionId, folder }) {
  const none = { text: '', save: () => {} };
  try {
    if (!transcript || !sessionId) return none;
    const fs = require('fs');
    const file = require('path').join(folder, SKILL_NOTICE_FILE);
    let all = {};
    try {
      const j = require('./stateFile.js').parseJson(fs.readFileSync(file, 'utf8'));
      if (j && typeof j === 'object' && !Array.isArray(j)) all = j;
    } catch {
      all = {}; // error-ignored: no record yet, so the whole transcript is read
    }
    const mine = Object.hasOwn(all, sessionId) ? all[sessionId] : null;
    const said = Array.isArray(mine?.said) ? mine.said.map(String) : [];
    const found = new Map();
    const { pos } = require('./trackGuard.js').countCompactionsFrom(transcript, { pos: mine?.pos }, {
      count: (text) => {
        for (const s of largeForeignSkills(text)) if (!said.includes(s.name)) found.set(s.name, Math.max(s.chars, found.get(s.name) ?? 0));
        return 0;
      },
    });
    const list = [...found].map(([name, chars]) => `${shortLine(name.replace(/[^\w:.@/ -]/g, ''), 60)} (${chars === SKILL_NOTICE_CHARS ? 'over 20,000' : `about ${Math.round(chars / 1000)},000`} characters)`);
    const text = list.length
      ? `Large skill in the context, not from Ravenseat: ${list.slice(0, 2).join(', ')}${list.length > 2 ? ` and ${list.length - 2} more` : ''}. ` +
        'It is carried along in every turn. Next time look such things up in a helper agent, which returns only the answer.'
      : '';
    const save = () => {
      try {
        delete all[sessionId];
        const next = Object.fromEntries([...Object.entries(all), [sessionId, { pos, said: [...said, ...found.keys()] }]].slice(-SKILL_NOTICE_SESSIONS));
        require('./store/fileBackend.js').writeText(file, `${JSON.stringify(next)}\n`);
      } catch {
        // error-ignored: the notice then comes once more
      }
    };
    return { text, save };
  } catch {
    return none; // error-ignored: advice only
  }
}
/**
 * COMMS-FORMAT-1 (owner 17.12): the chat format reminder, one line in the after-compact core. The queue skill's body
 * is summarized away by compaction, so the hard rules come back here (the full text: skill-queue-details.md "Chat format").
 */
const CHAT_FORMAT_LINE = 'Chat format: silent on routine substeps; no tables; number questions 1..N with Rec and a Reply hint.';
/** Room kept for the line that names the questions that did not fit (count and ids). */
const AFTER_COMPACT_OVERFLOW_ROOM = 320;
/** Task statuses that count as active in the after-compact text. */
const ACTIVE_STATUSES = new Set(['running', 'picked', 'review']);

/**
 * Pure (TOKEN-17): the active tasks of a queue (running, picked, review) as { id, status, title }, in queue order.
 * Empty for a queue without a task list.
 */
function activeTasks(queue) {
  const list = Array.isArray(queue?.tasks) ? queue.tasks : [];
  return list
    .filter((t) => t && typeof t === 'object' && ACTIVE_STATUSES.has(t.status))
    .map((t) => ({ id: String(t.id), status: t.status, title: typeof t.title === 'string' ? t.title : '' }));
}

/** `s` with whitespace folded, cut to `n` characters with an ellipsis. */
function shortLine(s, n) {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

/**
 * `text` within `n` characters: whole when it fits, else cut at the last line break in the second half of the room
 * (else at `n`) with `marker` after it; '' when not even the marker fits.
 */
function clip(text, n, marker = '\n… (truncated)') {
  const t = String(text ?? '');
  if (t.length <= n) return t;
  const room = n - marker.length;
  if (room <= 0) return '';
  const br = t.lastIndexOf('\n', room);
  return t.slice(0, br > room / 2 ? br : room) + marker;
}

/**
 * Pure (cicd-RV15): `text` cut to `n` characters in the middle, so its last part (from the last `sep` on, when that
 * part is at most half of n) stays whole: "<head>…; <tail>". Without such a tail, clip from the end with "…".
 */
function clipKeepTail(text, n, sep = '; ') {
  const t = String(text ?? '');
  if (t.length <= n) return t;
  const i = t.lastIndexOf(sep);
  const tail = i >= 0 ? t.slice(i) : '';
  if (!tail || tail.length > n / 2) return clip(t, n, '…');
  return clip(t.slice(0, i), n - tail.length, '…') + tail;
}

/** The active tasks in one line within `cap` characters, whole entries only, "+k more" for the rest. */
function activeLine(active, cap) {
  const items = active.map((t) => `${t.id} (${t.status})${t.title ? ` ${shortLine(t.title, 40)}` : ''}`);
  if (!items.length) return 'Active tasks: none.';
  const head = `Active tasks (${items.length}): `;
  const shown = [];
  for (const it of items) {
    const rest = items.length - shown.length - 1;
    const tail = rest > 0 ? `; +${rest} more (ravenseat show)` : '';
    if ((head + [...shown, it].join('; ') + tail).length > cap) break;
    shown.push(it);
  }
  const more = items.length - shown.length;
  return head + shown.join('; ') + (more ? `${shown.length ? '; ' : ''}+${more} more (ravenseat show)` : '');
}

/**
 * The open questions within `room` characters: whole entries only (a question and all its choices, never cut inside an
 * option), in the given order; the ones that did not fit are named by count and id on one line.
 */
function questionsBlock(question, room) {
  const list = Array.isArray(question) ? question : [];
  if (!list.length) return 'No open owner questions.';
  const entry = (s) =>
    `  ${s.sp}: ${shortLine(s.text ?? '(missing text)', AFTER_COMPACT_CAPS.questionText)}` +
    `${s.recommendation ? ` (recommendation: ${shortLine(s.recommendation, 200)})` : ''}` +
    (Array.isArray(s.choices) && s.choices.length ? s.choices.map((c, i) => `\n    ${i + 1}. ${c}`).join('') : '');
  const head = `Open owner questions (${list.length}):`;
  const shown = [];
  let used = head.length;
  let i = 0;
  for (; i < list.length; i++) {
    const e = entry(list[i]);
    if (used + 1 + e.length > room) break;
    shown.push(e);
    used += 1 + e.length;
  }
  const left = list.slice(i).map((s) => String(s.sp));
  if (!left.length) return [head, ...shown].join('\n');
  let ids = '';
  let n = 0;
  for (; n < left.length; n++) {
    const next = ids ? `${ids}, ${left[n]}` : left[n];
    if (next.length > AFTER_COMPACT_OVERFLOW_ROOM - 90) break;
    ids = next;
  }
  const rest = left.length - n;
  const over =
    `  ${left.length} more not shown here: ${ids}${rest ? ` +${rest} more` : ''} ` +
    '(ravenseat decide shows every one with its choices)';
  return [head, ...shown, over].join('\n');
}

/**
 * The resume instruction after compaction: what the orchestrator must do right away, without waiting for
 * the owner. With automatic compaction Claude Code continues the turn by itself; after a manual /compact no turn starts
 * by itself (the SessionStart hook cannot start one), so the instruction then applies to the first message afterwards.
 */
function resumeText(mode, { handover = false, clear = false } = {}) {
  const ravenseat = require('./projectRoot.js').cliCommand();
  // HANDOVER-PRUNE-1 and HANDOVER-LOG-RETIRE-1: the owner's rules and notes (handover.json) and the last round (from
  // queue.json) are the whole handover; there is no free-text note to read or keep updated. Without a Handover block
  // below (it failed open), step 1 points to `handover show`.
  const step1 =
    (handover
      ? '  1. Read the Handover block below: the owner\'s rules and notes (handover.json) and the last round from queue.json. '
      : `  1. The queue state below comes from queue.json; \`${ravenseat} handover show\` lists the owner's rules and notes (handover.json). `) +
    `Save a new owner instruction to remember with \`${ravenseat} handover rule "<text>"\`, a short-lived ` +
    `item with \`${ravenseat} handover note "<text>" --until <date>\`.`;
  return [
    `RESUME NOW (first answer any owner message from before the ${clear ? 'clear' : 'compaction'} that has no answer yet; a queue the owner stopped stays stopped):`,
    step1,
    `  2. ${ravenseat} orchestrator pulse`,
    `  3. Receive tracks that have delivered (track-result.md exists): ${ravenseat} receive <id>. Tracks under STARTED WITHOUT ` +
      `AGENT have no agent: ${ravenseat} set <id> waiting, then they come back in step 4.`,
    `  4. ${ravenseat} fill --scratchpad <scratchpad from the session>, and start ALL the agents it ` +
      'lists in the same turn.',
    clear
      ? '  After /clear no turn starts by itself: do this in the answer to the first message, even if it is just "continue".'
      : mode === 'auto'
      ? '  Automatic compaction: the turn continues by itself, so do this now.'
      : '  Manual /compact: no turn starts by itself, so do this in the answer to the first message afterwards, even ' +
        'if it is just "continue".',
  ].join('\n');
}

/** The heading of the rule block in CLAUDE.queue.md: the one source for the orchestrator rules (IN-17). */
const RULES_HEADING = '## Orchestrator rules';

/**
 * The "## Orchestrator rules" section of a CLAUDE.queue.md text, from its heading up to the next "## " heading (line
 * endings made \n, trailing blank lines dropped); null when the text has no such section.
 * @param {string} text
 * @returns {string|null}
 */
function orchestratorRules(text) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const from = lines.findIndex((l) => l.trimEnd() === RULES_HEADING);
  if (from < 0) return null;
  let to = lines.length;
  for (let i = from + 1; i < lines.length; i++)
    if (/^#{1,2} /.test(lines[i])) {
      to = i;
      break;
    }
  return lines.slice(from, to).join('\n').trimEnd();
}

/**
 * The rule block read at run time from the first file in `files` that exists and has the section (the project's own
 * CLAUDE.queue.md first, then the plugin's copy), so editing the source changes the always-loaded file and the text
 * after compaction alike. null when none has it. Fails open (a read error skips that file).
 * @param {string[]} files
 */
function readOrchestratorRules(files) {
  for (const f of files ?? []) {
    let text;
    try {
      text = require('node:fs').readFileSync(f, 'utf8');
    } catch {
      continue;
    }
    const block = orchestratorRules(text);
    if (block) return block;
  }
  return null;
}

/**
 * The one line that names the active ownerQuestions.mode (IN-17). remind (the default, also for an unknown value):
 * collect, never a blocking dialog while anything can run. dialog: ask with the dialog as soon as a question appears.
 * Friction: remind stops nothing (the questions wait in the chat and on the board), so it is the default; dialog is
 * for owners who want to answer at once and accept that the round waits on them.
 * @param {{ mode?: string }} [ownerQuestions]
 */
function ownerQuestionsModeLine(ownerQuestions) {
  return ownerQuestions?.mode === 'dialog'
    ? 'Owner questions (ownerQuestions.mode): dialog. Ask each new owner question with the dialog (/ravenseat:decide) ' +
        'as soon as it appears.'
    : 'Owner questions (ownerQuestions.mode): remind. One chat line each, never a blocking dialog while anything ' +
        'can run; /ravenseat:decide only when the owner asks or nothing can run.';
}

/**
 * additionalContext after /compact (SessionStart, matcher compact): a short queue state that the summary might otherwise
 * lose, and the resume instruction. The order is chosen so the most important comes first; the queue view is cut if
 * the cap is reached.
 * @param {{ show: string, question: Array<{ sp: string, text?: string|null, recommendation?: string|null,
 *   choices?: string[] }>,
 *   unpushed: number|null, base?: string, compactions: number, windDownRevoked?: boolean,
 *   mode?: 'auto'|'manual', g?: object, maxDraw?: number }} input
 *   `base` = baseBranch (config().baseBranch) for the line about unpushed commits.
 *   HANDOVER-LOG-RETIRE-1: there is no `now` input any more; the retired free-text note is never part of this text.
 *   `rules` = the "## Orchestrator rules" block (readOrchestratorRules), placed right after the resume instruction and
 *   before the questions, so a cut at the cap never reaches it; null/undefined = no block. The
 *   skills that carry the rules are summarized away by compaction, so the bound orchestrator gets them back here.
 *   `ownerQuestions` = config().ownerQuestions; its mode is named in one line (ownerQuestionsModeLine).
 *   `restore` = the hook's lower blocks (U5 shell and git bullets, snapshot), placed before the queue view so the view
 *   is trimmed first and the whole text stays under maxDraw (Claude Code's 10,000-character limit).
 *   TOKEN-17, the core (built first, each part capped by AFTER_COMPACT_CAPS, never trimmed by a later part):
 *   `drain` (the stop or drain state), `active` (activeTasks; undefined = no line), `decide` (the next decision,
 *   ownerWait.decideLine), `owner` (the owner's last messages, compactRestore.ownerBlock), `away` (the away rule) and
 *   `rescue`, then the resume instruction, the chat format line (CHAT_FORMAT_LINE) and a pointer to the full state. The rules, `restore`, the questions (whole
 *   entries; the rest by count and id) and the queue view each get their own cap after it, in that order.
 *   `handover` (HANDOVER-PRUNE-1) = queueHandover.handoverBlock: in the core right after the resume instruction, at most
 *   AFTER_COMPACT_HANDOVER_MAX; it replaces the active and unpushed lines, and the resume step 1 points to it.
 *   OUTPUT-REPEAT-1: `focusOrder` = queue.focus.order, for the short FOCUS line (shortFocus); `skill` = the notice about a
 *   large foreign skill (foreignSkillNotice), in the core.
 *   REPORT-JOIN-1: `held` = the reviewer reports held for the last one of their round (reportJoin.heldNotice), in the core,
 *   so the compacted session does not start those reviewers again.
 *   `clear` = after /clear, not a compaction; `idle` = that clear had no push window, only an idle queue (idleClearResume).
 */
function afterCompactText({
  show,
  question,
  unpushed,
  base = 'baseBranch',
  compactions,
  windDownRevoked = false,
  mode = 'manual',
  g = limits(),
  maxDraw = AFTER_COMPACT_MAX_DRAW,
  rules = null,
  ownerQuestions = undefined,
  drain = null,
  restore = '',
  active = undefined,
  decide = null,
  owner = null,
  away = null,
  handover = null,
  focusOrder = null,
  skill = null,
  held = null,
  clear = false,
  idle = false,
}) {
  const C = AFTER_COMPACT_CAPS;
  const str = (x) => (typeof x === 'string' ? x.trim() : '');
  // HANDOVER-PRUNE-1: the handover block (queueHandover.handoverBlock: rules, notes and the last round from queue.json)
  // comes right after the resume instruction inside the core, cut hard at AFTER_COMPACT_HANDOVER_MAX, so no later part
  // can take its room. It carries the active tasks and the unpushed count, so their own lines are left out then.
  const block = str(handover) ? clip(str(handover), AFTER_COMPACT_HANDOVER_MAX, '…') : '';
  // ---- The core (TOKEN-17): built first; every part has its own cap, so nothing after it can cut it. ----
  // CLEAR-WINDOW-2 (M2): after /clear in the clear window there is no summary and no compaction: clear-specific text.
  const core = clear
    ? [
        `[hook-after-compact] The owner cleared the context with /clear ${idle ? 'while the queue was idle' : `in the clear window after a push of ${base}`}; ` +
          'this is a fresh session with no summary. The queue state below was read from queue.json just now, and this ' +
          'session is now the bound orchestrator.',
      ]
    : [
        `[hook-after-compact] The session has been compacted (compaction no. ${compactions} in the session; mode: ` +
          `${modeText(mode)}). The queue state below was read from queue.json just now; trust it over the summary.`,
        // IN-20 FL-7: automatic compaction is silent; only manual mode has a cycle the owner takes part in.
        mode === 'auto'
          ? AUTO_SILENT
          : `Next time the context reaches about ${k(g.compact)}, it is time for a new compaction (the same cycle each time).`,
      ];
  if (windDownRevoked && !clear)
    core.push('The wind-down for this session is revoked (the owner compacted), so ravenseat fill works again.');
  // IN-18: the owner's drain (queueLogic.drainLine): the stop state comes first, so no later part can lose it.
  // cicd-RV15: a long drain reason is cut in the middle, so the closing "`ravenseat resume` to start new tracks" stays.
  if (str(drain)) core.push(clipKeepTail(str(drain), C.drain));
  if (Array.isArray(active) && !block) core.push(activeLine(active, C.active));
  // The next decision (ownerWait.decideLine). Whole or not at all: the hook acknowledges it only when it is in the text.
  if (str(decide) && str(decide).length <= C.decide) core.push(`Next decision: ${str(decide)}`);
  if (str(owner)) core.push(clip(str(owner), C.owner, '\n… (truncated)'));
  if (str(away)) core.push(clip(str(away), C.away, '…'));
  core.push(resumeText(mode, { handover: Boolean(block), clear }));
  if (block) core.push(block);
  if (str(held)) core.push(clip(str(held), C.held, '… (truncated; ravenseat pulse-check names them after 15 min)'));
  core.push(clip(CHAT_FORMAT_LINE, C.chat, '…'));
  if (str(skill)) core.push(clip(str(skill), C.skill, '…'));
  const cli = require('./projectRoot.js').cliCommand();
  core.push(
    `Full state: \`${cli} show\` (the queue), \`${cli} decide\` (every open decision with its choices), ` +
      `\`${cli} handover show\` (the rules and notes).`,
  );
  const head = core.join('\n');
  // ---- The rest, in priority order, each with its own cap inside what the core left. ----
  const modeLine = ownerQuestionsModeLine(ownerQuestions);
  const unpushedLine = block ? '' : `Unpushed commits on ${base}: ${unpushed == null ? 'unknown' : unpushed}`;
  const showHead = 'The queue (ravenseat show):';
  // Line breaks between the parts (at most 9) and the small fixed lines are paid before anything is shared out.
  let left = maxDraw - head.length - modeLine.length - unpushedLine.length - showHead.length - 12;
  const take = (text, cap, marker) => {
    const t = clip(text, Math.max(0, Math.min(cap, left)), marker);
    if (t) left -= t.length;
    return t;
  };
  const rulesPart = str(rules)
    ? take(String(rules).trimEnd(), C.rules, '\n… (rules truncated; read "## Orchestrator rules" in CLAUDE.queue.md)')
    : '';
  const restorePart = str(restore) ? take(str(restore), C.restore, '\n… (truncated)') : '';
  // The other questions: a capped share, whole entries only, the rest named by count and id.
  // With choices, they follow numbered on their own lines (the owner answers with ravenseat resolve <id> --choice <n>).
  const questionsPart = questionsBlock(question, Math.max(0, Math.min(C.questions, left - AFTER_COMPACT_OVERFLOW_ROOM)));
  left -= questionsPart.length;
  const v = shortFocus(show, focusOrder).trimEnd();
  const showPart = clip(v, Math.max(0, Math.min(C.show, left)), '\n… (truncated; run ravenseat show)');
  const text = [head, rulesPart, modeLine, unpushedLine, questionsPart, restorePart, showHead]
    .filter(Boolean)
    .join('\n');
  // The last guard only: the caps above keep the text inside maxDraw, and the core comes first.
  return `${text}\n${showPart}`.slice(0, maxDraw);
}

// =============================================================
// Context guards after automatic compaction (tracks, the orchestrator's pause advice and the track end gate).
//
// `autoCompactWindow: 300000` (settings.queue.json) applies to every session, the tracks too, so they compact at about
// 267k. A PARTIAL guard at 280k alone would then practically never trigger. The rule: a track may compact once. PARTIAL
// comes at the SECOND compaction, or at a hard limit, whichever happens first. After the first compaction the track
// gets one short reminder to check the mission, the branch and its commits.
// =============================================================

/** Agent types the track guards below apply to (the queue's track agents; bare names, see projectRoot.bareAgentType). */
const TRACK_AGENT_TYPES = new Set(['track', 'track-d']);

/**
 * Hard context limit for tracks (tokens), the same value as the old guard (trackGuard.TRACK_THRESHOLD). With the default
 * autoCompactWindow (300k) the track compacts before it gets here, so the limit only triggers when the window is raised
 * (or the compaction does not happen). Overridden with TRACK_CONTEXT_WARNING in hook-track-context.mjs.
 */
const TRACK_HARD_LIMIT = 280_000;

/**
 * The PARTIAL setting for hook-track-context.mjs: TRACK_CONTEXT_WARNING (tokens) wins; else trackContext.partialK in
 * queue.config.json (thousand tokens, 0 = off: no PARTIAL at the 2nd compaction or at a hard limit); else 280k.
 * Friction: PARTIAL ends a track early and costs a resume round; on by default (today's behavior) because a track far
 * past its window costs much more per turn than a fresh one.
 * @returns {{ off: boolean, hardLimit: number }}
 */
function trackPartial(env = {}, cfg = {}) {
  const fromEnv = Number(env.TRACK_CONTEXT_WARNING);
  if (Number.isFinite(fromEnv) && fromEnv > 0) return { off: false, hardLimit: fromEnv };
  const k = cfg?.trackContext?.partialK;
  if (k === 0) return { off: true, hardLimit: TRACK_HARD_LIMIT };
  if (typeof k === 'number' && Number.isFinite(k) && k > 0) return { off: false, hardLimit: k * 1000 };
  return { off: false, hardLimit: TRACK_HARD_LIMIT };
}

/** The markers in hook-track-context.mjs's state file (the triggered list). */
const KEY_COMPACT1 = 'compact1';
const KEY_PARTIAL = 'partial';

const COMPACT1_MESSAGE =
  '[contextGuard] You have been compacted once. Check the mission path, the branch and what is committed before you ' +
  'continue.';

/** Has the PARTIAL message been given? State files from before this guard hold the threshold as a number (e.g. 280000). */
function partialSaid(triggered = []) {
  return triggered.includes(KEY_PARTIAL) || triggered.some((x) => typeof x === 'number');
}

/**
 * Should the track agent get a message now (PostToolUse)?
 * @param {{ agentType?: string|null, compactions?: number, context?: number|null, hardLimit?: number,
 *   triggered?: Array<string|number> }} a
 * @returns {null | { key: 'compact1'|'partial', cause: 'compaction'|'hard', message: string, compactions: number }}
 */
function assessTrackContext({
  agentType,
  compactions = 0,
  context = null,
  hardLimit = TRACK_HARD_LIMIT,
  triggered = [],
  partialOff = false,
} = {}) {
  if (!agentType || !TRACK_AGENT_TYPES.has(agentType)) return null;
  if (partialSaid(triggered)) return null; // PARTIAL is given once; after it no reminder is needed
  const n = Number.isFinite(compactions) && compactions > 0 ? compactions : 0;
  const over =
    typeof context === 'number' && Number.isFinite(context) && hardLimit > 0 && context >= hardLimit;
  // partialOff (trackContext.partialK 0): never PARTIAL; the first compaction reminder below stays.
  if (!partialOff && (n >= 2 || over)) {
    const why =
      n >= 2
        ? `You have been compacted ${n} times`
        : `Your context is about ${k(context)} tokens (hard limit ${k(hardLimit)})`;
    return {
      key: KEY_PARTIAL,
      cause: n >= 2 ? 'compaction' : 'hard',
      compactions: n,
      message:
        `[contextGuard] ${why}. Finish the step you are on, commit, write handover.md (what is done, what remains, ` +
        'next command) and deliver PARTIAL. Every turn now costs much more than in a new track.',
    };
  }
  if (n === 1 && !triggered.includes(KEY_COMPACT1))
    return { key: KEY_COMPACT1, cause: 'compaction', compactions: n, message: COMPACT1_MESSAGE };
  return null;
}

// ----- Soft checkpoint for long tracks (hook-track-context.mjs, CTX-SOFT-1) -----
// WHY: the most expensive track agents ran 200-400 turns and spent most of them at 150k-265k context, below the hard
// PARTIAL limit, so every late turn re-read the large context. Measured 13.12 on the 408 track transcripts kept
// (Opus 5.5 list prices; a fresh continuation starts at about 30k and costs about $1 in re-orientation): for the 10
// most expensive tracks a handover at 150k/80 turns would have saved about $22-30 of a $148 tail; across all 102 tracks
// that pass the limit a handover pays only when much work remains (handing over a short tail loses the $1). So the
// soft checkpoint is ONE reminder, never a stop: commit what works, write handover.md, then finish when the rest is
// short or deliver PARTIAL with the rest as a continuation. The hard limit (assessTrackContext) is unchanged.
// OFF by default (fix round 1): summed over all tracks the saving was net negative in the measurement, so the reminder
// ships switched off and logs a "softCheckpoint" time log row when it fires, so its effect can be measured first.
// Settings: trackContext.softK (thousand tokens) and trackContext.softTurns (model turns) in queue.config.json, both
// default 0 (off); the suggested on values are softK 150 and softTurns 80 (SOFT_ON_CONTEXT / SOFT_ON_TURNS); whichever
// comes first triggers; 0 switches that trigger off, both 0 = no soft checkpoint.
// trackContext.partialK 0 (PARTIAL off) switches the soft checkpoint off too, unless softK/softTurns are set.
// TRACK_SOFT_CONTEXT (tokens) and TRACK_SOFT_TURNS win over the settings when they are positive numbers.

/** Default soft limits: context in tokens and model turns; 0 = off (the soft checkpoint is off by default). */
const TRACK_SOFT_CONTEXT = 0;
const TRACK_SOFT_TURNS = 0;
/** The suggested values to switch it on with (trackContext.softK 150 / softTurns 80); from the measurement above. */
const SOFT_ON_CONTEXT = 150_000;
const SOFT_ON_TURNS = 80;
/** The marker in hook-track-context.mjs's triggered list. A string, so partialSaid (numbers = old PARTIAL) never sees it. */
const KEY_SOFT = 'soft';
/** Turns a continuation pays off after: below this many remaining turns finishing is cheaper (the measurement above). */
const SOFT_FINISH_TURNS = 30;

/**
 * The soft checkpoint setting: env (TRACK_SOFT_CONTEXT tokens, TRACK_SOFT_TURNS) wins when positive, else
 * trackContext.softK / softTurns (0 = that trigger off), else the defaults. A value that is not a number: the default.
 * @returns {{ context: number, turns: number, off: boolean }} context/turns 0 = that trigger is off
 */
function trackSoft(env = {}, cfg = {}) {
  const pick = (envValue, cfgValue, scale, std) => {
    const e = Number(envValue);
    if (Number.isFinite(e) && e > 0) return e;
    if (cfgValue === 0) return 0;
    if (typeof cfgValue === 'number' && Number.isFinite(cfgValue) && cfgValue > 0) return cfgValue * scale;
    return std;
  };
  const tc = cfg?.trackContext ?? {};
  // PARTIAL switched off (trackContext.partialK 0) and no soft setting of its own: the soft checkpoint, which also
  // speaks of PARTIAL, is off too, so the owner's off switch is not undone by a second message.
  const own = (x) => x !== undefined && x !== null;
  const ownEnv = (x) => Number.isFinite(Number(x)) && Number(x) > 0;
  if (
    trackPartial(env, cfg).off &&
    !own(tc.softK) &&
    !own(tc.softTurns) &&
    !ownEnv(env.TRACK_SOFT_CONTEXT) &&
    !ownEnv(env.TRACK_SOFT_TURNS)
  )
    return { context: 0, turns: 0, off: true };
  const context = pick(env.TRACK_SOFT_CONTEXT, tc.softK, 1000, TRACK_SOFT_CONTEXT);
  const turns = pick(env.TRACK_SOFT_TURNS, tc.softTurns, 1, TRACK_SOFT_TURNS);
  return { context, turns, off: context === 0 && turns === 0 };
}

/**
 * Model turns in transcript text: assistant rows with usage, one per message id (the streamed rows of one turn share
 * it). `last` is the id of the last turn counted before this text, so a turn split over two reads counts once. A row
 * without an id (another client) counts on its own. Cut or broken lines are skipped.
 * @param {string} text @param {string|null} [last] @param {{ client?: object }} [o] the adapter (default: the default client)
 * @returns {{ n: number, last: string|null }}
 */
function countTurns(text, last = null, { client = defaultClient() } = {}) {
  const E = entriesOf(client);
  if (!E) return { n: 0, last: last ?? null };
  let n = 0;
  let id = last ?? null;
  for (const l of String(text ?? '').split('\n')) {
    if (!l.includes(E.MARK.usage)) continue;
    const o = E.parse(l);
    if (o === undefined) continue;
    const e = E.entry(o);
    // AUD-B5-2: a synthetic API error row (usage 0) is no model turn.
    if (e.kind !== 'assistant' || !e.usage || e.synthetic || e.apiError) continue;
    const mid = e.messageId ?? null;
    if (mid !== null && mid === id) continue;
    id = mid;
    n++;
  }
  return { n, last: id };
}

/**
 * Should the track get the soft checkpoint reminder now? Once per agent (KEY_SOFT), never after PARTIAL, and only for
 * track agents. Context or turns, whichever reaches its limit first; a limit of 0 is off.
 * @param {{ agentType?: string|null, context?: number|null, turns?: number, triggered?: Array<string|number>,
 *   soft?: { context: number, turns: number, off?: boolean } }} a
 * @returns {null | { key: 'soft', cause: 'context'|'turns', message: string }}
 */
function assessSoftCheckpoint({ agentType, context = null, turns = 0, triggered = [], soft = trackSoft() } = {}) {
  if (!agentType || !TRACK_AGENT_TYPES.has(agentType)) return null;
  if (!soft || soft.off || triggered.includes(KEY_SOFT) || partialSaid(triggered)) return null;
  const overContext =
    soft.context > 0 && typeof context === 'number' && Number.isFinite(context) && context >= soft.context;
  const overTurns = soft.turns > 0 && Number.isFinite(turns) && turns >= soft.turns;
  if (!overContext && !overTurns) return null;
  const why = overContext
    ? `your context is about ${k(context)} tokens (soft limit ${k(soft.context)})`
    : `you have run ${turns} turns (soft limit ${soft.turns})`;
  return {
    key: KEY_SOFT,
    cause: overContext ? 'context' : 'turns',
    message:
      `[contextGuard] Soft checkpoint: ${why}, and every further turn re-reads all of it. Commit what works now and ` +
      'write handover.md (what is done, what remains, next command). If you can finish within about ' +
      `${SOFT_FINISH_TURNS} turns, finish and deliver; otherwise deliver PARTIAL with the rest as a continuation. ` +
      'This reminder comes once.',
  };
}

// ----- Pause advice (hook-context.mjs, the orchestrator only) -----

/** The pause advice is given from this context size (tokens). Overridden with CONTEXT_PAUSE. */
const PAUSE_THRESHOLD = 150_000;

const PAUSE_TIP =
  'Tip: run /compact before the break. A pause longer than the cache lifetime (1 h on a subscription main session, ' +
  '5 min with an API key or for subagents set to 5 min) writes the whole context to the cache again.';

/**
 * Phrases that say the owner is leaving the machine, in English and Norwegian (the queue's first users). Whole words
 * only: "pause" in "pauseButton" must not trigger. \b does not work with non-ASCII letters, so the boundaries are
 * letter/digit lookarounds with the u flag. "away" and "back in" alone are left out on purpose ("right away", "put it
 * back in").
 */
const PAUSE_WORDS = [
  'have to go',
  'got to go',
  'gotta go',
  'heading out',
  'leaving now',
  'stepping away',
  'be back',
  'back later',
  'afk',
  'brb',
  'going to bed',
  'good night',
  'taking a break',
  'pause',
  'må reise',
  'skal reise',
  'går nå',
  'drar nå',
  'må gå',
  'borte',
  'tilbake om',
  'legger meg',
  'god natt',
];
const PAUSE_RE = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${PAUSE_WORDS.map((o) => o.replace(/ /g, '\\s+')).join('|')})(?![\\p{L}\\p{N}])`,
  'iu',
);

/** Does the message say the owner is leaving the machine? System messages (agent done and the like) never count. */
function isPauseMessage(prompt) {
  const p = String(prompt ?? '');
  if (isSystemMessage(p)) return false;
  return PAUSE_RE.test(p);
}

/**
 * The pause advice as hook output (advice only, never block), or null. The shape is the other
 * advices' ({ systemMessage, additionalContext }), so hook-context.mjs merges it the same way.
 * FL-7: in auto compact mode (compactMode(queue) === 'auto') the queue rule is to never mention context size or
 * compaction to the owner, so there is no tip; the caller (hook-context.mjs) passes the mode. Manual keeps the tip.
 * Friction: none added, it only leaves out a line in auto mode.
 * @param {{ prompt: string, n: number|null, orchestrator: boolean, threshold?: number, mode?: 'auto'|'manual' }} a
 */
function pauseAdvice({ prompt, n, orchestrator, threshold = PAUSE_THRESHOLD, mode = 'manual', client = defaultClient() }) {
  if (!orchestrator) return null;
  if (mode === 'auto') return null;
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= threshold) return null;
  if (!isPauseMessage(prompt)) return null;
  return { ...ownerMessage(PAUSE_TIP, client), additionalContext: PAUSE_TIP };
}

// ----- SubagentStop gate (hook-track-end.mjs) -----

const END_REASON =
  'Finish: commit the work and write the RESULT line (or PARTIAL/REFUSE with the reason) before you stop.';

/**
 * An end line: the RESULT line, or PARTIAL / REFUSE (with a reason), at the start of a line (AUD-B5-2: "the PARTIAL
 * output so far" mid-sentence is no end line).
 */
const END_LINE = /^\s*(?:RESULT\s+status=|PARTIAL\b|REFUSE[DS]?\b)/m;

/**
 * Has the agent written an end line in its last message? Looks at `last_assistant_message` from the hook input and at the
 * last assistant rows of the transcript (text, and `message` in a SubagentHandback call, where the report is delivered).
 * @param {{ lastMessage?: string|null, text?: string|null, maxRows?: number }} a
 */
function hasEndLine({ lastMessage = null, text = null, maxRows = 3, client = defaultClient() } = {}) {
  if (lastMessage && END_LINE.test(String(lastMessage))) return true;
  const E = entriesOf(client);
  if (!E) return false; // no transcript reader: no end line seen (the stricter answer)
  const lines = String(text ?? '').split('\n');
  let seen = 0;
  for (let i = lines.length - 1; i >= 0 && seen < maxRows; i--) {
    const l = lines[i];
    if (!l.includes(E.MARK.assistant)) continue;
    const o = E.parse(l);
    if (o === undefined) continue; // the first line of the tail may be cut
    const e = E.entry(o);
    if (e.kind !== 'assistant' || !e.parts) continue;
    seen++;
    for (const p of e.parts) {
      const parts = p.kind === 'text' ? [p.text] : p.kind === 'tool' ? [p.input?.message, p.input?.content] : [];
      if (parts.some((b) => typeof b === 'string' && END_LINE.test(b))) return true;
    }
  }
  return false;
}

/**
 * Should the gate stop the agent (SubagentStop, decision: block)?
 * @param {{ agentType?: string|null, commits: number|null, hasEndLine: boolean, alreadyBlocked: boolean,
 *   stopHookActive?: boolean, enabled?: boolean }} a  commits = the track's own commits on its branch since head_start
 *   (null = unknown); enabled = trackEnd.gate (default true).
 * @returns {null | { decision: 'block', reason: string }}
 * Fails open: an unknown agent type, an unknown commit count or a block already given gives null.
 * Friction: the block costs the track one extra turn, once per agent. On by default (today's behavior): an empty
 * delivery costs a whole new agent. trackEnd.gate false lets the track stop without it.
 */
function assessEndGate({ agentType, commits, hasEndLine: ended, alreadyBlocked, stopHookActive = false, enabled = true, client }) {
  if (enabled === false) return null;
  if (!agentType || !TRACK_AGENT_TYPES.has(agentType)) return null;
  if (alreadyBlocked || stopHookActive) return null; // once per agent: no loop
  if (typeof commits !== 'number' || !Number.isFinite(commits)) return null;
  if (commits > 0 || ended) return null;
  return block(END_REASON, client ?? defaultClient());
}

module.exports = {
  TRACK_AGENT_TYPES,
  TRACK_HARD_LIMIT,
  KEY_COMPACT1,
  KEY_PARTIAL,
  COMPACT1_MESSAGE,
  partialSaid,
  trackPartial,
  assessTrackContext,
  TRACK_SOFT_CONTEXT,
  TRACK_SOFT_TURNS,
  SOFT_ON_CONTEXT,
  SOFT_ON_TURNS,
  KEY_SOFT,
  SOFT_FINISH_TURNS,
  trackSoft,
  countTurns,
  assessSoftCheckpoint,
  PAUSE_THRESHOLD,
  PAUSE_TIP,
  isPauseMessage,
  pauseAdvice,
  END_REASON,
  hasEndLine,
  assessEndGate,
  COMPACT_COMMAND,
  AUTOCOMPACT_ON,
  AUTOCOMPACT_OFF,
  AUTOCOMPACT_FILE,
  compactMode,
  modeText,
  COMPACT_FOCUS,
  compactFocus,
  countCompactions,
  afterCompactBound,
  afterCompactBinding,
  withoutWindDown,
  afterPushClearWindow,
  rebindAfterClear,
  applyClearRebind,
  AFTER_COMPACT_MAX_DRAW,
  AFTER_COMPACT_CAPS,
  CHAT_FORMAT_LINE,
  AFTER_COMPACT_HANDOVER_MAX,
  activeTasks,
  SKILL_NOTICE_FILE,
  largeForeignSkills,
  foreignSkillNotice,
  afterCompactText,
  orchestratorRules,
  RULES_HEADING,
  readOrchestratorRules,
  STANDARD,
  limits,
  isSystemMessage,
  isOverridden,
  ORCHESTRATOR_CALLS,
  lastOrchestratorCall,
  orchestratorBinding,
  inWindDown,
  assess,
  withWindDown,
  hookOutput,
};
