// =============================================================
// approval/transcript.js: the owner's latest chat message from the session transcript (PERM-12B r1): the frames
// that are not the owner's, hand-backs, loop rows and the owner answer with its time. Reads only the named file.
// Split out of lib/approvalAsk.js (SPLIT-APPROVAL-1), which re-exports the public names; no behaviour change.
// =============================================================
'use strict';

const NAMES = require('../productNames.js');
const { escapeRe } = require('./calls.js');
const { hashOf } = require('./ownerSaid.js');
const { ASSENT_KEEP_MS } = require('./assent.js');
const { asksQuestion, quotesQuestion } = require('./ownerLine.js');

// ---- PERM-12B r1: the owner's latest chat message, from the session transcript --------------------------------------

/** How much of the transcript's end the guard reads for the owner's latest message (a cut start line is skipped). */
const OWNER_LINE_TAIL = 1024 * 1024;
/**
 * OWNER-LINE-MIDTURN-1: how far back the guard reads when that tail gives no line. A compaction writes over 1 MB of its
 * own rows after the owner's message (22.12: 1.4 MB before the owner call), and 30 minutes of a busy session is 4 to 5 MB.
 */
const OWNER_LINE_FAR = 8 * OWNER_LINE_TAIL;

/**
 * The owner's latest chat message in a transcript's JSONL text (the rule of clients/claude/ownerPending.js), or null,
 * also when a newer owner message still waits in the input queue (fail closed). Pure.
 */
function ownerLineOf(jsonlText) {
  return ownerAnswerOf(jsonlText)?.text ?? null;
}

/** OWNER-LINE-3 (FR-102): how a subagent hand-back can read when it arrives as a turn of its own. */
const HANDBACK_TEXT = /^\s*(?:\[Subagent hand-back\]|Another Claude session sent a message)/i;

/**
 * OWNER-LINE-3 (FR-102): the owner's words of a human-shaped row, or null when the row is Claude Code's own: a task
 * notification, a hand-back (<agent-message>, "Another Claude session sent a message"), a teammate message, a loop
 * prompt, a meta or scheduled turn, or nothing but system reminders. Such a row arrives as a user turn and was read as
 * the owner's newest message, so a call that quoted the real newest line fell through to a dialog.
 * r1 (S-L1): a hand-back's plain text ("[Subagent hand-back]", "Another Claude session sent a message") can also be
 * pasted by the owner, so it is not skipped (an older line would stay the newest): it gives BLIND, no line known.
 */
const BLIND = Symbol('blind');
/** r3 (H1): a text block that is one system reminder as a whole (Claude Code adds it as a block of its own). */
const WHOLE_REMINDER = /^\s*<system-reminder>[\s\S]*<\/system-reminder>\s*$/;
/** r3 (H1): a row that is one system block from its first tag to its last (lib/clients/claude/entries.js, the tags). */
const WHOLE_SYSTEM = /^\s*<(task-notification|agent-message|teammate-message)\b[^>]*>[\s\S]*<\/\1\s*>\s*$/i;
/**
 * PUSH-HOLD-FLOW-1 r1 (FR-200): a REPL event Claude Code queues by itself (`<event kind="repl-eval" ...>...</event>`,
 * its enqueue, remove and dequeue rows), as a whole block with no other event tag inside: Claude Code's own, never an
 * owner line. Read as one, it was an owner entry the input queue never gave back, so a push word "waited" for good.
 * Owner words before or after the frame keep the block the owner's.
 * r2 (review security L1): only the exact shape Claude Code writes: kind, then an ISO `at`, then plain name="value"
 * attributes, and a body with no tag in it. Residual: an owner who pastes such a whole frame by hand has it dropped too;
 * an agent cannot write an owner row, so it cannot use this to hide one.
 * r3 (review L1): attribute names may hold a hyphen, digit or capital and the time an offset, so a newer Claude Code
 * frame is not read as an owner line by its attribute spelling. A shape it still misses (a `<` in the body) stays an
 * owner line: the push holds (fail closed), never goes on. Pinned on the frames of the 26.12 session (pushChatWord.test.ts).
 */
const WHOLE_REPL_EVENT =
  /^\s*<event kind="repl-[a-z]+(?:-[a-z]+)*" at="\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})"(?: [A-Za-z][\w-]*="[^"<>]*")*>[^<]*<\/event>\s*$/;
const isReplEvent = (text) => typeof text === 'string' && WHOLE_REPL_EVENT.test(text);
/**
 * r3 (M1): the away loop's prompt, the pulse-check call alone: `[Run] [`][npx] [<cli>] pulse-check --flag [value] ...[`][.]`.
 * Flags and their values only, so no owner word fits in it. FAULT-PUSH-1: the flags of cli/pulseCheck.mjs that a loop
 * can have, each with the value it takes there (a time, a number, a name) or none, so in "--agent stop" the stop is the owner's.
 */
const PULSE_FLAGS = [
  '(?:agent|full|include-owner)',
  'until[ =](?:\\d{1,2}:\\d{2}|\\d{4}-\\d{2}-\\d{2}(?:T\\d{2}:\\d{2}(?::\\d{2}(?:\\.\\d+)?)?(?:Z|[+-]\\d{2}:?\\d{2})?)?)',
  'max-(?:ticks|merged)[ =]\\d+',
  'max-spend[ =]\\d+(?:\\.\\d+)?',
  '(?:session|scratchpad)[ =][^\\s`-][^\\s`]*',
].join('|');
const pulseCall = (flags) =>
  `(?:run\\s+)?(\`?)(?:npx\\s+)?(?:${escapeRe(NAMES.CLI_NAME)}\\s+)?pulse-check(?:\\s+--(?:${flags}))*\\1\\.?`;
const PULSE_CALL = pulseCall(PULSE_FLAGS);
const LOOP_LINE = '(?:/loop\\s+\\d+[smhd]\\s+)?';
/**
 * FAULT-PUSH-1 r2: a call with flags only, some of them not a loop's ("--unhold T-1"). A value with no digit, "_", "/",
 * "\", ":", "=" or "-" in it is a plain word, so "--agent stop" does not fit (only --session and --scratchpad take one).
 */
const OTHER_CALL = new RegExp(
  `^\\s*${LOOP_LINE}${pulseCall('(?:session|scratchpad)[ =][^\\s`-][^\\s`]*|(?!(?:session|scratchpad)[ =])[a-z][\\w-]*(?:[ =](?![^\\d\\s`_/\\\\:=-]+(?:[\\s`]|$))[^\\s`-][^\\s`]*)?')}\\s*$`,
  'i',
);
let loopForms = null;
/**
 * r3 (M1): the whole-row loop prompt forms: the rescue pulse prompt word for word (lib/rescuePulse.js loopLines, its
 * end, checklist and scratchpad as patterns), the pulse-check call alone, and a /loop line with either. Built once;
 * when rescuePulse.js cannot load, only the call forms are known (the rescue prompt then counts as owner words: a deny).
 */
function loopPromptForms() {
  if (loopForms) return loopForms;
  let rescue = null;
  try {
    const MARK = (s) => `\u0001${s}\u0001`;
    const { prompt } = require('../rescuePulse.js').loopLines({ now: 0, hours: 1, cli: NAMES.CLI_NAME, checklist: MARK('C'), scratch: MARK('S') });
    rescue = escapeRe(prompt)
      .replace(escapeRe(` --scratchpad ${MARK('S')}`), '(?: --scratchpad [^`\\n]+)?')
      // cicd-RV48 (S4-L1): the checklist slot is the checklist path only (it always ends docs/pulse-checklist.md, no
      // comma, semicolon, ! or ?, no dot before a space), so owner words such as "x. nei, park T-1." never fit in it.
      .replace(escapeRe(MARK('C')), '(?:[^\\n,;!?.]|\\.(?!\\s))*?docs/pulse-checklist\\.md')
      .replace(escapeRe('1970-01-01T01:00Z'), '\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}Z');
  } catch {
    rescue = null; // error-ignored: the rescue prompt is then not known as a loop prompt (fail closed)
  }
  const one = rescue ? `(?:${rescue}|${PULSE_CALL})` : PULSE_CALL;
  loopForms = new RegExp(`^\\s*${LOOP_LINE}${one}\\s*$`, 'i');
  return loopForms;
}
/**
 * A typed /loop as Claude Code stores it: its name and arguments in command tags, and nothing outside them. general-RV52:
 * its message tag holds the word "loop" only; with other words in it the row is the owner's.
 */
const COMMAND_MESSAGE = '(?:<command-message>loop</command-message>\\s*)?';
const LOOP_COMMAND = new RegExp(
  `^\\s*${COMMAND_MESSAGE}<command-name>/loop</command-name>\\s*${COMMAND_MESSAGE}<command-args>([^<]*)</command-args>\\s*$`,
);
/** r3 (M1): a loop prompt is a whole row in a known loop form that runs pulse-check --until; anything else is no loop prompt. */
const isLoopRow = (text) => {
  if (!/--until\b/.test(text)) return false;
  const typed = LOOP_COMMAND.exec(text);
  return loopPromptForms().test(typed ? `/loop ${typed[1]}` : text);
};

/** OWNER-LINE-LLM-1: every system tag of a block, open or close, with its name (lower case) and whether it closes. */
const SYSTEM_TAG_ALL = /<(\/?)(task-notification|agent-message|teammate-message|system-reminder)\b[^>]*>/gi;

/**
 * OWNER-LINE-LLM-1 (owner line in the same message as an agent report): a text block's owner words, outside the system
 * frames: the text before its first system tag and after its last one. Only Claude Code writes those two ends (the
 * frame opens before any report body and closes after it, the trust WHOLE_SYSTEM already places in a row's last tag),
 * so a report body that forges tags can only ever stand between them, and the text between is never read. BLIND (fail
 * closed) when the first tag closes, the last tag opens, or nothing outside the frames is left.
 */
function outsideFrames(block) {
  const tags = [...String(block).matchAll(SYSTEM_TAG_ALL)];
  if (!tags.length) return block;
  const first = tags[0];
  const last = tags[tags.length - 1];
  if (first[1] === '/' || last[1] !== '/') return BLIND;
  const words = [block.slice(0, first.index), block.slice(last.index + last[0].length)].map((s) => s.trim()).filter(Boolean);
  return words.length ? words.join(' ') : BLIND;
}

/** PUSH-FRICTION-1 (AUD-B3-5 review L2): outsideFrames for another reader (lib/pushBatch.js chatRowWords): null is BLIND. */
function ownerTextOutsideFrames(block) {
  const words = outsideFrames(block);
  return words === BLIND ? null : words;
}

/** The text blocks of a message's content (a string is one block); images and tool results add nothing. */
function blockList(content) {
  if (typeof content === 'string') return [content];
  if (!Array.isArray(content)) return [];
  return content.filter((c) => c && c.type === 'text' && typeof c.text === 'string').map((c) => c.text);
}

/**
 * A content's blocks without Claude Code's own (r4 M1: each block on its own, a whole reminder or a whole system block;
 * the greedy whole match never spans two blocks), each as its words outside the system frames; null when one is BLIND.
 */
function ownBlocks(content) {
  const own = blockList(content).filter((b) => !WHOLE_REMINDER.test(b) && !WHOLE_SYSTEM.test(b) && !isReplEvent(b)).map(outsideFrames);
  return own.includes(BLIND) ? null : own;
}

/**
 * r3: the owner's words of a row's content: null when the row is Claude Code's own (only reminder blocks, one system
 * block as a whole, or a loop prompt as a whole); BLIND when a block's system tags leave no owner words outside the
 * frames (H1: text between system tags is never salvaged, a hand-back body can forge close tags; OWNER-LINE-LLM-1:
 * outsideFrames keeps the text before the first and after the last tag) or the text opens like a plain hand-back; else
 * the row's owner words without its whole reminder and system blocks.
 */
function rowWords(content) {
  const own = ownBlocks(content);
  if (own === null) return BLIND;
  if (!own.length && blockList(content).length) return null; // only system reminders and system blocks
  const text = own.join(' ');
  if (isLoopRow(text)) return null;
  if (HANDBACK_TEXT.test(text)) return BLIND;
  if (/--until\b/.test(text) && OTHER_CALL.test(text)) return BLIND; // FAULT-PUSH-1 r2: maybe a model's loop prompt
  return text;
}

function ownerWords(e, content) {
  if (e.isMeta === true || e.turnOrigin === 'task_notification' || e.turnOrigin === 'scheduled') return null;
  return rowWords(content);
}

/** The names a tool call that schedules a prompt, or a scheduled turn, leaves in its row (scheduledTexts). */
const SCHEDULE_MARKS = ['CronCreate', 'ScheduleWakeup', '"scheduled"'];

/**
 * The scheduled prompts a row shows (trimmed): clients/claude/entries.js scheduledPrompts, a ScheduleWakeup call's, and a
 * scheduled turn's blocks without the frames Claude Code added to that turn.
 */
function scheduledTexts(e) {
  const calls = e?.type === 'assistant' && Array.isArray(e.message?.content) ? e.message.content : [];
  const wakeups = calls.filter((c) => c?.type === 'tool_use' && c.name === 'ScheduleWakeup').map((c) => c.input?.prompt);
  const turn = e?.type === 'user' && e.turnOrigin === 'scheduled' ? (ownBlocks(e.message?.content) ?? []) : [];
  return [...require('../clients/claude/entries.js').scheduledPrompts(e), ...wakeups, ...turn].filter((p) => typeof p === 'string').map((p) => p.trim());
}

/** A slash command as Claude Code stores it (its name, message and arguments in command tags, nothing outside them). */
const COMMAND_ROW =
  /^\s*(?:<command-message>([^<]*)<\/command-message>\s*)?<command-name>\/([^<]*)<\/command-name>\s*(?:<command-message>([^<]*)<\/command-message>\s*)?(?:<command-args>([^<]*)<\/command-args>)?\s*$/;
/** The line a stored slash command was given as ("/name args"), or null; other words in its message tag are the owner's. */
function commandLine(text) {
  const [, before, name, after, args] = COMMAND_ROW.exec(text) ?? [];
  if (!name || [before, after].some((m) => m !== undefined && m !== name)) return null;
  return `/${name} ${args ?? ''}`.trim();
}

/** A text as its lines with the whitespace collapsed, blank ones left out, each between line breaks; a system frame has lines of its own. */
function linesOf(text) {
  const own = text.replace(/<\/?(?:task-notification|agent-message|teammate-message|system-reminder)\b/gi, '\n$&').replace(/<\/(?:task-notification|agent-message|teammate-message|system-reminder)\s*>/gi, '$&\n');
  return `\n${own.split('\n').map((l) => l.trim().replace(/\s+/g, ' ')).filter(Boolean).join('\n')}\n`;
}

/** The prompts of a set as linesOf, the longest first; kept per set, which only grows. */
const promptLines = new WeakMap();
function promptLinesOf(scheduled) {
  const kept = promptLines.get(scheduled);
  if (kept?.size === scheduled.size) return kept.list;
  const list = [...scheduled].map(linesOf).filter((p) => p.trim()).sort((a, b) => b.length - a.length);
  promptLines.set(scheduled, { size: scheduled.size, list });
  return list;
}

/**
 * general-RV52 r2, the one rule: a block holds a scheduled prompt when the prompt stands raw in it as whole lines (linesOf),
 * searched before any system frame is stripped, so no tag in the prompt and no frame added to it hides it. Gives the
 * block without its prompts, or null when it holds none. A stored slash command is also read as the line it was given as.
 */
function withoutPrompts(block, scheduled) {
  for (const text of [block, commandLine(ownerTextOutsideFrames(block) ?? '')]) {
    const lines = linesOf(text ?? '');
    let rest = lines;
    for (const p of promptLinesOf(scheduled)) while (rest.includes(p)) rest = rest.replace(p, '\n');
    if (rest !== lines) return rest;
  }
  return null;
}

const FRAME = /<(task-notification|agent-message|teammate-message|system-reminder)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
/** Is a text nothing but system frames? */
// r2 (review security L2): a whole REPL event is a system frame here too, as in ownBlocks and pushBatch chatRowBlocks.
const onlyFrames = (text) => WHOLE_REMINDER.test(text) || WHOLE_SYSTEM.test(text) || isReplEvent(text) || !text.replace(FRAME, '').trim();

/**
 * OWNER-LINE-AGE-1: is a row nothing but `scheduled` prompts seen so far (scheduledTexts) and system frames? Then it is Claude
 * Code's own turn, also when it is marked human (the rule of clients/claude/ownerPending.js). A row with no text (an owner
 * message's enqueue row) never is, not even for a blank prompt.
 */
function isScheduledText(content, scheduled) {
  const blocks = blockList(content);
  const rest = blocks.map((b) => withoutPrompts(b, scheduled));
  return rest.some((r) => r !== null) && blocks.every((b, i) => onlyFrames(rest[i] ?? b));
}

/**
 * general-RV52: the owner's words of a human row, plain or mid-turn. A block that holds a scheduled prompt can be a model's
 * text (its CronCreate call), so it is never an answer: only the other blocks are read. With none left the row is
 * BLIND when other words stand beside the prompt (they can be the owner's "stop", so an older line must not stand). A row
 * that is only the prompt gives null, Claude Code's own row, when it names the loop call (lib/pushBatch.js namesLoopCall),
 * else `none`: BLIND for a plain row (the owner can have typed a short prompt's words too), null for a mid-turn row, so a
 * timer's prompt never takes away the owner's line before it (OWNER-LINE-AGE-1).
 * REVIEW-2612-REST-2: a row that is BLIND as a whole stays BLIND when a prompt in it is known: knowing more prompts never
 * makes a held row an owner line.
 */
function humanWords(e, content, scheduled, none) {
  const words = ownerWords(e, content);
  const blocks = blockList(content);
  const kept = blocks.filter((b) => withoutPrompts(b, scheduled) === null);
  if (words === null || kept.length === blocks.length) return words;
  const { isLoopPrompt } = require('../clients/claude/entries.js');
  if (isScheduledText(content, scheduled)) return ownBlocks(content)?.some(isLoopPrompt) ? null : none;
  if (words === BLIND) return BLIND;
  return ownerWords(e, kept.map((text) => ({ type: 'text', text }))) || BLIND;
}

/** HF-FLOW-C: a user row that holds only tool results (the main session's own tool calls coming back). */
const onlyToolResults = (content) =>
  Array.isArray(content) && content.length > 0 && content.every((c) => c && typeof c === 'object' && c.type === 'tool_result');

/** SHORT-YES-ANY-1: how many of the session's newest texts since the last owner line are kept to find its question in. */
const TEXTS_MAX = 20;

/** Adds an assistant row's text ({ id, at, text }) to the list; the rows of one message (same id) are one text. */
function addText(list, { id, at, text }) {
  const prev = list[list.length - 1];
  if (prev && id && prev.id === id) prev.text = `${prev.text}\n${text}`;
  else list.push({ id, at, text });
  if (list.length > TEXTS_MAX) list.shift();
}

/**
 * SHORT-YES-ANY-1 (FR-178): the text an owner line answers: the newest of the session's texts since the previous owner
 * line that asks something in its own words, so a status line written after the question does not hide it; when none
 * asks, the newest text; null for no text. Fix round 2: asksQuestion (a question mark anywhere, the rule assentNamesCall
 * reads too), never a narrower test: a newer question it missed would let the yes answer an older one. cicd-RV132, RV134: a
 * question set as a block quote, in code or in quotes ends the search too (every line is read as a quoted one, so only a
 * URL's "?" is none); a bare yes to it passes nothing (assentNamesCall reads own words).
 */
const askedOf = (list) => askedEntry(list)?.text ?? null;
/** askedOf with its time: the { id, at, text } it is. */
function askedEntry(list) {
  const asks = (text) => asksQuestion(text) || quotesQuestion(text.replace(/^/gm, '> '));
  for (let i = list.length - 1; i >= 0; i -= 1) if (asks(list[i].text)) return list[i];
  return list[list.length - 1] ?? null;
}

/**
 * ownerLineOf with the message's key: `{ text, key }`, key `uuid:<uuid>` or `row:<sha256 of the row>`.
 * HF-FLOW-C: plus `asked`, the main session's question before that owner row (askedOf: its newest assistant message that
 * asks, else its newest one), when there is one. Fail closed: anything between that text and the owner row other than
 * the session's own texts and tool results clears it (a hand-back, a task notification, a system or reminder row, a
 * compaction, an API error row, a non-owner turn), and a mid-turn queued owner message never has one.
 * OWNER-LINE-MIDTURN-1: with `maxAgeMs`, a line older than that, or with no time, is no line.
 * OWNER-LINE-AGE-1: `at` is the line's time whenever its row has one that parses, also across a compaction.
 * general-RV52: `before` holds the scheduled prompts of the rows before the text (scheduledBefore).
 */
function ownerAnswerOf(jsonlText, o = {}) {
  return readAnswer(jsonlText, o).answer;
}

/** YES-LIST-1: the newest of the session's texts that is a numbered list of proposals (ownerCall.js proposalList), or null when a newer one asks something. */
function listEntry(list) {
  const { proposalList } = require('./ownerCall.js');
  // EXT-GUARDS-1: in a numbered list a question in quotes or code counts too (as in askedEntry), so a list that
  // proposalList turned down for one never leaves the yes to an older list.
  const quoted = (text) => (/^[ \t]*(?:[-*#]+[ \t]+)?\d{1,2}[.):][ \t]/m.test(text) ? text.replace(/^/gm, '> ') : text);
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (proposalList(list[i].text)) return list[i].text;
    if (asksQuestion(list[i].text) || quotesQuestion(quoted(list[i].text))) return null;
  }
  return null;
}

/**
 * ownerAnswerOf as { answer, final, waits }. `final`: no answer, and no older row can give one (the newest line is BLIND, or
 * older than `maxAgeMs`). YES-LIST-1 (FR-273): `waits`: there is no answer because a newer owner message is not read yet; the
 * line before it ({ text }, null when it is not known), for the hold's text only: it never passes a call.
 */
function readAnswer(jsonlText, { now = Date.now(), maxAgeMs = null, before = [] } = {}) {
  const { QUEUED_MAX_MS, takeQueued } = require('../clients/claude/ownerPending.js');
  let last = null;
  let lastAt = NaN;
  let key = null;
  let asked = null;
  const said = []; // the main session's texts `asked` is read from
  const clear = () => {
    said.length = 0;
  };
  const keyOf = (e, line) => (typeof e.uuid === 'string' && e.uuid ? `uuid:${e.uuid}` : `row:${hashOf(line)}`);
  // OWNER-YES-1 (loose): the main session's texts since the last owner line ({ id, at, text }, one per message), and the
  // owner lines in order ({ text, key, asked, looseAsked, at }). Unlike `said`, a hand-back or notification row does not
  // clear the texts: the question is still the session's own words. A line's looseAsked is askedOf the texts written at or
  // before the line's own time (a mid-turn message's enqueue time), so text the owner could not have read never counts.
  // A BLIND row, a compaction and an API error clear them (fail closed).
  const texts = [];
  const lines = [];
  const addLine = (words, k, rigidAsked, atText) => {
    if (words === BLIND) {
      [texts.length, lines.length] = [0, 0];
      return;
    }
    const at = Date.parse(atText ?? '');
    const seen = texts.filter((t) => !Number.isFinite(at) || !Number.isFinite(t.at) || t.at <= at);
    const q = askedEntry(seen);
    lines.push({ text: words, key: k, asked: rigidAsked, looseAsked: q?.text ?? null, askedAt: q?.at, list: listEntry(seen), at });
    texts.length = 0;
    if (lines.length > 20) lines.shift();
  };
  // HF2-OWNER (B3b): the entries still in the input queue, oldest first. An owner entry a lost dequeue left behind stops
  // counting after ownerPending's QUEUED_MAX_MS (a real one comes in at the next tool result or turn end); a time that
  // does not parse keeps counting (fail closed: no line).
  // OWNER-LINE-MIDTURN-1: Claude Code's own entries are kept too, marked `system` (never waiting), and ownerPending's
  // takeQueued picks the one a row takes: a dequeue has no text, so it took the owner's entry for a hand-back's.
  const queued = [];
  const scheduled = new Set(before); // the scheduled prompts seen so far: their enqueue row has only the text
  // r2 (S2-M1): only a text that is wholly Claude Code's own is system; owner words in it count as waiting.
  const isSystem = (text) => rowWords(text) === null || isScheduledText(text, scheduled);
  let taken = 0; // owner entries a dequeue or remove took, whose message has not come in yet
  /** Takes out the owner's entries enqueued at or before `at` (a time that does not parse stays), never a system one. */
  const dropOwnerUpTo = (at) => {
    for (let i = queued.length - 1; i >= 0; i -= 1) if (!queued[i].system && (at === Infinity || queued[i].at <= at)) queued.splice(i, 1);
  };
  for (const line of String(jsonlText ?? '').split('\n')) {
    if (!line || line[0] !== '{') continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue; // the first line of a tail read is usually cut
    }
    if (!e || typeof e !== 'object') continue;
    for (const p of scheduledTexts(e)) scheduled.add(p); // a subagent's row (isSidechain) can schedule one too
    if (e.isSidechain === true) continue;
    if (e.type === 'queue-operation') {
      if (e.operation === 'enqueue') {
        const known = typeof e.content === 'string'; // an owner message's enqueue row has no text
        const at = Date.parse(e.timestamp ?? ''); // node-safety-ok: NaN keeps waiting (checked where `waiting` is set)
        queued.push({ at, text: known ? e.content : '[message]', system: known && isSystem(e.content) });
      } else if (e.operation === 'dequeue' || e.operation === 'remove') {
        const q = takeQueued(queued, e.content, isSystem);
        if (q && !q.system) taken += 1;
      } else if (e.operation === 'popAll') dropOwnerUpTo(Infinity); // the owner took the waiting messages back to edit them
      continue;
    }
    if (e.type === 'user' && e.origin?.kind === 'human' && e.isCompactSummary !== true) {
      const words = humanWords(e, e.message?.content, scheduled, BLIND);
      if (words == null) {
        clear(); // HF-FLOW-C: a hand-back, notification or reminder row: no question stands before the next line
        continue;
      }
      last = words;
      lastAt = Date.parse(e.timestamp ?? ''); // node-safety-ok: NaN is no line in the maxAgeMs check below
      key = keyOf(e, line);
      asked = words === BLIND ? null : askedOf(said);
      addLine(words, key, asked, e.timestamp);
      clear();
      queued.length = 0;
      taken = 0;
    } else if (
      e.type === 'attachment' &&
      e.attachment?.type === 'queued_command' &&
      (e.attachment.origin?.kind === 'human' || e.attachment.humanTurn === true)
    ) {
      const words = humanWords(e.attachment, e.attachment.prompt, scheduled, null);
      clear(); // HF-FLOW-C: a mid-turn message answers no finished question
      if (words == null) continue;
      last = words;
      lastAt = Date.parse(e.attachment.timestamp ?? e.timestamp ?? ''); // node-safety-ok: as for a user row above
      key = keyOf(e, line);
      asked = null;
      addLine(words, key, null, e.attachment.timestamp ?? e.timestamp);
      // Its own entry only: one a dequeue or remove already took, else (a lost remove) the one still queued.
      if (taken) taken -= 1;
      else takeQueued(queued, blockList(e.attachment.prompt).join(' '), isSystem);
      // An older owner entry still here lost its dequeue or remove: this message is newer. The 5 ms: Claude Code can
      // stamp the enqueue row 1 ms after the message itself.
      dropOwnerUpTo(lastAt + 5);
    } else if (e.type === 'assistant') {
      // HF-FLOW-C: the main session's own text; an API error or synthetic row is no question.
      const m = e.message;
      if (!m || typeof m !== 'object' || e.isApiErrorMessage === true || m.model === '<synthetic>') {
        clear();
        texts.length = 0; // OWNER-YES-1: no question stands across an API error either
        continue;
      }
      const blocks = blockList(m.content).filter((t) => t.trim());
      if (!blocks.length) continue; // a tool call or thinking block of the same turn
      const id = typeof m.id === 'string' && m.id ? m.id : null;
      const at = Date.parse(e.timestamp ?? ''); // node-safety-ok: addLine checks it with Number.isFinite
      for (const list of [said, texts]) addText(list, { id, at, text: blocks.join('\n') });
    } else if (e.type === 'user') {
      if (!onlyToolResults(e.message?.content)) {
        clear(); // HF-FLOW-C: any other user row (notification, compaction summary)
        taken = 0; // what the dequeue before it took was this turn's own prompt, no message still to come
      }
      if (e.isCompactSummary === true) [texts.length, lines.length] = [0, 0]; // OWNER-YES-1: a compaction ends both
    } else if (e.type === 'system' && e.subtype === 'compact_boundary') {
      clear();
      [texts.length, lines.length] = [0, 0];
    }
  }
  // S-L1: a newest row that only looks like a hand-back (BLIND) is no line at all (fail closed).
  const waiting = queued.some((q) => !q.system && (!Number.isFinite(q.at) || !Number.isFinite(now) || now - q.at <= QUEUED_MAX_MS));
  if (waiting || last == null || last === BLIND)
    return { answer: null, final: last === BLIND, waits: waiting ? { text: typeof last === 'string' ? last : null } : null };
  if (maxAgeMs != null && !(Math.abs(now - lastAt) <= maxAgeMs)) return { answer: null, final: true }; // too old, or no time (NaN)
  const out = asked ? { text: last, key, asked } : { text: last, key };
  // LOCK-GUARD-1 (owner 17.12 freshness rule): the newest line's time, so an owner call on a line over 30 min old is
  // denied. OWNER-LINE-AGE-1: from lastAt, since a compaction empties `lines` and the age rules read no time as not old.
  if (Number.isFinite(lastAt)) out.at = lastAt;
  // OWNER-YES-1: the loose reading, only when it has something. Its question names what a loose assent covers
  // (approvals.assent loose only) and, in every mode, a question registered after the line (ownerCall.js lateNamed).
  const newest = lines[lines.length - 1];
  const earlier = [];
  for (let i = lines.length - 2; i >= 0; i -= 1) {
    const l = lines[i];
    if (!Number.isFinite(l.at) || !Number.isFinite(now) || now - l.at > ASSENT_KEEP_MS || l.at > now) break;
    // FIX-APPROVAL-IDS-1 (M5): each older line keeps its own time (the loop above only keeps lines with one), so a
    // question registered after it is late for it (ownerCall.js lateQuestions), and spend.js spendKeyAt reads it.
    earlier.push({ text: l.text, key: l.key, ...(l.asked ? { asked: l.asked } : {}), looseAsked: l.looseAsked, at: l.at });
  }
  const looseAsked = newest && newest.key === key ? newest.looseAsked : null;
  // MERGE-YES-PLAIN-1: the question's time, so a yes to one asked before a merge guard stop never covers that stop.
  // YES-LIST-1: `list`, the numbered list of proposals a plain yes covers (ownerCall.js yesCoversList).
  const list = looseAsked ? newest.list : null;
  if (looseAsked || earlier.length)
    out.loose = { asked: looseAsked, ...(looseAsked && Number.isFinite(newest.askedAt) ? { askedAt: newest.askedAt } : {}), ...(list ? { list } : {}), earlier };
  return { answer: out, final: false };
}

/** How much of the transcript scheduledBefore reads at a time. */
const SCHEDULE_STEP = 8 * 1024 * 1024;

/** The scheduled prompts of the rows in `buf` that hold a mark (scheduledTexts), added to `found`. */
function addScheduled(buf, found) {
  for (const mark of SCHEDULE_MARKS) {
    for (let i = buf.indexOf(mark); i >= 0; ) {
      const nl = buf.indexOf(0x0a, i);
      const stop = nl < 0 ? buf.length : nl;
      const row = buf.subarray(buf.lastIndexOf(0x0a, i) + 1, stop);
      try {
        // A tool call is an assistant row's; most rows that name one are long request or attachment rows, never parsed.
        if (mark === '"scheduled"' || row.includes('"assistant"')) for (const p of scheduledTexts(JSON.parse(row.toString('utf8')))) found.add(p);
      } catch {
        // error-ignored: a row that is not JSON holds no prompt, as in ownerAnswerOf
      }
      i = buf.indexOf(mark, stop);
    }
  }
}

/**
 * general-RV52: the scheduled prompts in the rows of a transcript that start before byte `to`, where a tail read starts:
 * a prompt scheduled long ago would else read as the owner's once its CronCreate row is out of the tail (the push reader's
 * scheduledBefore, lib/pushBatch.js). A row the tail cuts is one of them. The part is searched as bytes, in steps, and only
 * a row with a mark is parsed (a transcript can be hundreds of MB). A failed read throws. The answers are kept in memory
 * per file and offset (rows are only ever added at the end), so one command never looks back twice (spend.js asks per key).
 * `via`: an earlier offset to read up to first and go on from, when that one is asked for too (the far tail's).
 */
const lookedBack = new Map();
function scheduledBefore(fs, file, to, via = 0) {
  const key = `${to} ${file}`;
  if (!lookedBack.has(key)) {
    const older = via > 0 && via < to ? scheduledBefore(fs, file, via) : null;
    if (lookedBack.size >= 20) lookedBack.clear(); // a long-lived process
    lookedBack.set(key, readScheduledBefore(fs, file, older ? via : 0, to, new Set(older)));
    if (older) lookedBack.set(`${via} ${file}`, older); // also after the clear
  }
  return lookedBack.get(key);
}
/** The rows that start from byte `start` (a row cut there is no JSON, and was read with the part before it) and before `to`. */
function readScheduledBefore(fs, file, start, to, found) {
  const fd = fs.openSync(file, 'r');
  try {
    const step = Buffer.alloc(SCHEDULE_STEP);
    let rest = Buffer.alloc(0);
    for (let at = start; ; ) {
      // Up to `to`, then small steps to the end of the row it cuts.
      const n = fs.readSync(fd, step, 0, at < to ? Math.min(step.length, to - at) : 64 * 1024, at);
      const buf = Buffer.concat([rest, step.subarray(0, n)]);
      const from = at - rest.length;
      at += n;
      // The last of these rows ends at the first line break at or after the byte before `to`.
      const last = at < to ? -1 : buf.indexOf(0x0a, Math.max(0, to - 1 - from));
      if (last >= 0 || n === 0) {
        addScheduled(last >= 0 ? buf.subarray(0, last) : buf, found);
        return found;
      }
      const whole = buf.lastIndexOf(0x0a) + 1;
      addScheduled(buf.subarray(0, whole), found);
      rest = buf.subarray(whole);
    }
  } finally {
    fs.closeSync(fd);
  }
}

/** A row marked human (ownerAnswerOf): with none in a text it has no owner line, whatever was scheduled before it. */
const HUMAN_MARK = /"human"|"humanTurn"/;

/**
 * ownerAnswerOf the last `bytes` of the file. The rows before them are read when they could change it: also with no answer,
 * since a prompt scheduled there and waiting in the queue reads as an owner message not read yet (REVIEW-2612-REST-1). They
 * add only which texts are scheduled prompts: a row that is nothing else stops being an owner message, so the owner's line
 * before it can be the newest. A row the guard could not read as the owner's never becomes one by it (humanWords), and any
 * other waiting text still gives no answer. A line that is too old is not looked back for. `whole`: no older row can help.
 */
function answerInTail(reader, fs, file, bytes, o = {}) {
  const tail = reader?.readTail(file, bytes) ?? null;
  if (!tail) return { answer: null, whole: true };
  let read = readAnswer(tail.text, o);
  if (tail.fromStart || (!read.answer && !HUMAN_MARK.test(tail.text))) return { answer: read.answer, whole: tail.fromStart, waits: read.waits };
  if (o.maxAgeMs != null && read.final) return { answer: null, whole: true };
  // The far tail's part first, so the read for the near one goes on from there and the far one reads nothing again.
  const before = scheduledBefore(fs, file, tail.size - bytes, tail.size - OWNER_LINE_FAR);
  if (before.size) read = readAnswer(tail.text, { ...o, before });
  return { answer: read.answer, whole: read.final, waits: read.waits };
}

/**
 * The owner's latest chat message from the end of the transcript file (transcript_path), or null. Never throws.
 * `host` is currentHost's { env, cursor } (default: this process; HN-3b).
 */
function ownerLineOfTranscript(file, { host } = {}) {
  return ownerAnswerOfTranscript(file, { host })?.text ?? null;
}

/** r2: ownerLineOfTranscript with the message's key (ownerAnswerOf), or null. Never throws. */
function ownerAnswerOfTranscript(file, o = {}) {
  return ownerReadOfTranscript(file, o).answer;
}

/** YES-LIST-1: ownerAnswerOfTranscript as { answer, waits } (readAnswer), one read for both. Never throws. */
function ownerReadOfTranscript(file, { host, fsImpl = require('node:fs') } = {}) {
  if (typeof file !== 'string' || !file) return { answer: null, waits: null };
  try {
    // The owner's session is the host's (lib/hostSession.js, HN-3b); a host without transcripts knows no owner line.
    // SELF-ACCESS-1: a Codex session file is known by its first row, an Antigravity transcript by its folder (AGY-OWNER-APP-1),
    // and their readers give the same kind of rows.
    const own = [require('../clients/antigravity/session.js'), require('../clients/codex/session.js')].find((r) => r.isSession(file));
    const reader = own ?? require('../hostSession.js').hostPart('transcripts', host);
    const near = answerInTail(reader, fsImpl, file, OWNER_LINE_TAIL);
    if (near.answer || near.whole) return { answer: near.answer, waits: near.waits ?? null };
    // OWNER-LINE-MIDTURN-1: no line in the tail: look further back, for a line of the last 30 minutes only. The longer
    // text ends with the same rows, so a waiting message or a BLIND newest row there still gives no line.
    const far = answerInTail(reader, fsImpl, file, OWNER_LINE_FAR, { maxAgeMs: ASSENT_KEEP_MS });
    return { answer: far.answer, waits: far.waits ?? null };
  } catch {
    return { answer: null, waits: null }; // error-ignored: no owner line known; the question stays (fail closed)
  }
}

module.exports = {
  ownerLineOf,
  ownerTextOutsideFrames,
  isLoopRow,
  isReplEvent,
  isScheduledText,
  ownerAnswerOf,
  ownerLineOfTranscript,
  ownerAnswerOfTranscript,
  ownerReadOfTranscript,
};
