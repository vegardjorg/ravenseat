'use strict';
// =============================================================
// ownerPending.js: is there a message from the owner that the main session has not answered yet? (OWNER-FIRST, owner
// 11.12: "spørsmål mellom oppgaver fanges"; the queue ran on for 20 min while the owner's questions waited.)
//
// Reads the tail of the session transcript (JSON lines) and compares two times:
//   - the newest owner message: a `user` entry or a mid-turn `queued_command` attachment whose origin.kind is "human",
//     or a queued prompt still waiting (a `queue-operation` enqueue with no dequeue/remove after it);
//   - the newest assistant text (an assistant entry with a non-empty text block), which is what the owner reads.
// Owner message newer than the last assistant text, or a queued prompt still waiting: pending. The hook
// (hook-owner-first.mjs) then denies the next queue step until the session has written to the owner.
// TOKEN-1 (13.12): a queued entry holds steps only when it may be the owner's. What Claude Code queues by itself (a
// <task-notification>, an <agent-message> hand-back, a prompt the transcript shows is scheduled) never holds; the
// classification lives in the adapter (./entries.js isSystemMessage, scheduledPrompts). A dequeue or remove takes the
// entry with its text when it names one, not simply the oldest.
// Pure: no file access; the hook passes the text.
// =============================================================

const { SYNTHETIC_MODEL, isSystemMessage, scheduledPrompts } = require('./entries.js');
// The strict rule: the whole text is the loop's own call. isLoopPrompt also matches an owner message that quotes it.
const { isLoopRow, isReplEvent } = require('../../approval/transcript.js');

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((c) => (c && c.type === 'text' ? c.text || '' : c && c.type === 'image' ? '[image]' : ''))
    .join(' ');
}

// A queued message older than this, never taken (a restart or a compact can drop the dequeue), no longer holds steps.
// U3 (audit 12.12 P0-2.4): was 60 min. A real queued message comes in as soon as the turn ends, and the deny itself
// says to end the turn, so 10 min is long enough; a lost dequeue no longer locks the queue commands for an hour. A
// message that has come in (a queued_command attachment or a new owner turn) also takes the queued entries before it.
const QUEUED_MAX_MS = 10 * 60 * 1000;

// The queued entry a dequeue or remove takes (TOKEN-1): the one with the same text, else the oldest of the same kind
// (system or not), else the oldest. A remove names its text, so it no longer takes an older owner message by mistake.
// H12: a known system text (`isSystem`) with no system entry queued (its enqueue row was before the tail) takes
// nothing: falling back to the oldest could take a waiting owner message and let a queue step through.
function takeQueued(queued, content, isSystem) {
  if (!queued.length) return null;
  if (typeof content === 'string') {
    let i = queued.findIndex((q) => q.text === content);
    const system = isSystem(content);
    if (i < 0) i = queued.findIndex((q) => q.system === system);
    if (i >= 0) return queued.splice(i, 1)[0];
    if (system) return null;
  }
  return queued.splice(0, 1)[0];
}

function ownerPending(jsonlText, { now = Date.now() } = {}) {
  let lastOwner = null; // { at, text }
  let lastAnswerAt = '';
  // TOKEN-1: the input queue also carries what Claude Code queues by itself (a task notification, a subagent's
  // hand-back, a scheduled prompt). The enqueue row has only the text, so such entries are kept (a dequeue or remove
  // must take the right one) but marked `system` and never hold steps. A text no rule knows stays cautious: it holds.
  const rows = [];
  const scheduled = new Set();
  for (const line of String(jsonlText || '').split('\n')) {
    if (!line || line[0] !== '{') continue;
    try {
      const e = JSON.parse(line);
      if (e && typeof e === 'object') rows.push(e);
    } catch {
      continue; // the first line of a tail read is usually cut
    }
  }
  for (const e of rows) for (const p of scheduledPrompts(e)) scheduled.add(p.trim());
  // H12: a Ravenseat loop prompt (pulse-check --until) is known by its text, so it never holds even when its CronCreate
  // row is no longer in the tail; any other unknown text stays cautious.
  const isSystem = (text) => isSystemMessage(text) || isLoopRow(text) || isReplEvent(text) || scheduled.has(text.trim());
  const queued = [];
  // V1 (P1-2): the entries a dequeue took that no queued_command attachment has matched yet. The attachment of a
  // dequeued message takes its own entry here, so it never takes the next message still waiting in `queued`.
  const taken = [];
  for (const e of rows) {
    const at = e.timestamp || '';
    if (e.type === 'queue-operation') {
      if (e.operation === 'enqueue') {
        const known = typeof e.content === 'string';
        const text = known ? e.content : '[message]';
        queued.push({ at, text, system: known && isSystem(text) });
      } else if (e.operation === 'dequeue') {
        const q = takeQueued(queued, e.content, isSystem);
        if (q && !q.system) taken.push(q); // a system entry never has an owner attachment to match
      } else if (e.operation === 'remove') takeQueued(queued, e.content, isSystem);
      // The owner fetched the waiting messages back into the input field, so none of theirs waits any more.
      else if (e.operation === 'popAll') queued.splice(0, queued.length, ...queued.filter((q) => q.system));
      continue;
    }
    if (e.isSidechain) continue;
    if (e.type === 'user' && e.origin && e.origin.kind === 'human' && !e.isCompactSummary) {
      lastOwner = { at, text: textOf(e.message && e.message.content) };
      // A new owner turn has taken everything queued before it.
      while (queued.length && !(Date.parse(queued[0].at) > Date.parse(at))) queued.shift();
      taken.length = 0;
    } else if (
      e.type === 'attachment' &&
      e.attachment &&
      e.attachment.type === 'queued_command' &&
      ((e.attachment.origin && e.attachment.origin.kind === 'human') || e.attachment.humanTurn === true)
    ) {
      const text = textOf(e.attachment.prompt);
      // B8-2: a system or scheduled prompt that comes in as an attachment is never the owner's (user rows need origin
      // kind human above); any queued entry of it is system and never holds.
      if (isSystem(text)) continue;
      // B8-2: dated by delivery (the row's own time), not by when it was typed: model text written before the model saw
      // the message is no answer to it. The attachment time only when the row has none.
      lastOwner = { at: at || e.attachment.timestamp || '', text };
      // A message that came in mid-turn was taken from the input queue: drop the oldest queued entry at or before it
      // (its dequeue may be lost; self-heal instead of holding steps until the cap). V1 (P1-2): only when no dequeue took
      // it already: a dequeued entry with the same text, else the oldest dequeued one, is this message's.
      const ti = taken.findIndex((q) => q.text === lastOwner.text);
      if (ti >= 0) taken.splice(ti, 1);
      else if (taken.length) taken.shift();
      else {
        const qi = queued.findIndex((q) => q.text === lastOwner.text);
        const inAt = Date.parse(at || lastOwner.at);
        const oi = queued.findIndex((q) => !q.system); // the oldest owner entry, never a system one before it
        const firstAt = oi >= 0 ? Date.parse(queued[oi].at) : NaN;
        if (qi >= 0) queued.splice(qi, 1);
        else if (Number.isFinite(inAt) && Number.isFinite(firstAt) && firstAt <= inAt) queued.splice(oi, 1);
      }
    } else if (e.type === 'assistant' && e.message && Array.isArray(e.message.content)) {
      // B8-2: an API error row (429/529, synthetic text) is no answer the owner reads; same test as entries.js.
      if (e.isApiErrorMessage === true || e.message.model === SYNTHETIC_MODEL) continue;
      if (e.message.content.some((c) => c && c.type === 'text' && String(c.text || '').trim())) lastAnswerAt = at;
    }
  }
  // A time that does not parse never holds steps (NaN compared with anything is false, which kept such an entry forever).
  const live = queued.filter((q) => {
    if (q.system) return false;
    const t = Date.parse(q.at);
    return Number.isFinite(t) && now - t <= QUEUED_MAX_MS;
  });
  if (live.length) return { pending: true, waiting: true, at: live[0].at, text: live.map((q) => q.text).join(' / ') };
  const ownerMs = lastOwner ? Date.parse(lastOwner.at) : NaN;
  const answerMs = lastAnswerAt ? Date.parse(lastAnswerAt) : -Infinity;
  if (lastOwner && Number.isFinite(ownerMs) && ownerMs > answerMs) return { pending: true, waiting: false, at: lastOwner.at, text: lastOwner.text };
  return { pending: false };
}

// The queue steps the guard holds back: they start or move work, so they wait until the owner has been answered.
// Reads (show, info, pulse, changelog), owner records (resolve, undo) and gates are not steps.
// ravenseat.mjs: the vendored install (`node scripts/orchestrator/ravenseat.mjs fill`).
// AUD-B3-6 (B19): the name must be the command run (at the line start or after ; & | ( or a newline, after variable
// assignments, sudo, npx or node and its flags, as a bare word or a path), and quoted text is read as text first
// (unquoted), so `git commit -m "fix ravenseat merge bug"` and `grep "ravenseat start"` are no steps. A quoted span that
// is the program path (it ends in the name) or the script of sh -c / pwsh -Command stays.
// Fix round 2 (tests M1, sec L1): command position is a line start, a separator or then/do, followed by any run of
// env assignments and launchers (env, command, time, timeout N, nohup, exec, sudo, npx [-y], pnpm exec, node with its
// flags, cmd /c).
// AUD-B3-6F (sec L1, tests M1 round 3): each launcher with its own flags (an allow-list per launcher, so a flag's
// value is never taken for the program): env -i / -u NAME / -C DIR, command -p, time -p, exec -a NAME, sudo -u USER,
// timeout -s SIG N, npx --yes / -p PKG, pnpm exec|dlx, npm exec [--], yarn [exec|dlx], pnpx, bunx, xargs -I {} / -n N,
// nice -n N, cmd /d /s /c, and an unquoted pwsh or powershell [-NoProfile …] -Command|-c script.
// autonomi-RV15: a lone `--` ends a launcher's own options (`sudo -- ravenseat fill`, `timeout -- 5 …`).
// autonomi-RV18 (sec L2): every word has ONE reading, or repeats of a launcher backtrack 2^n in the hook. So a flag that
// takes a value never stands alone before a word that can be its value (`sudo -u nohup`: nohup is the user), a timeout
// duration starts with a digit, . $ % + or is a quoted word (q, unquotedText) or inf: never `--`, a flag, an assignment
// or another launcher. `yarn exec` is yarn and then the exec launcher.
const END_OF_OPTIONS = String.raw`(?:\s+--(?=\s))?`;
const DURATION = String.raw`(?:[\d.$%+]\S*|q[^\s=]*(?=\s)|inf(?:inity)?(?=\s))`;
const LAUNCHER = [
  String.raw`[A-Za-z_]\w*=\S*`,
  String.raw`env(?:\s+(?:-[uC]\s*[^\s-]\S*|--(?:unset|chdir)[=\s]\S+|-[iv0S]+|--(?:ignore-environment|null|debug|split-string)))*${END_OF_OPTIONS}`,
  String.raw`command(?:\s+-[pvV]+)?${END_OF_OPTIONS}`,
  String.raw`time(?:\s+-[pv]+|\s+--(?:portability|verbose))*${END_OF_OPTIONS}`,
  `nohup${END_OF_OPTIONS}`,
  String.raw`exec(?:\s+-a\s+\S+|\s+-[cl]+)*${END_OF_OPTIONS}`,
  // autonomi-RV12 (sec L1), autonomi-RV18: a flag that takes a value takes the next word, a dash word too (`-u -u x`: the
  // user is -u), and stands alone only before a lone `--`, so `-u -u -u …` has one reading and never backtracks 2^n.
  String.raw`sudo(?:\s+(?:-[ugCDhpRrT]\s+(?!--\s)\S+|--[\w-]+=\S+|-(?![ugCDhpRrT]\s+(?!--\s)\S)[A-Za-z]+))*${END_OF_OPTIONS}`,
  String.raw`timeout(?:\s+(?:-[sk]\s+(?!--\s)\S+|--[\w-]+(?:=\S+)?|-(?![sk]\s+(?!--\s)\S)[A-Za-z]+))*${END_OF_OPTIONS}\s+${DURATION}`,
  String.raw`npx(?:\s+(?:-p\s+\S+|--package(?:=|\s+)\S+|-y|--yes|--no|--no-install|-q|--quiet))*${END_OF_OPTIONS}`,
  String.raw`pnpm\s+(?:exec|dlx)`,
  String.raw`npm\s+exec(?:\s+--yes|\s+-y)*(?:\s+--)?`,
  String.raw`yarn(?:\s+dlx)?`,
  'pnpx',
  'bunx',
  String.raw`xargs(?:\s+(?:-[IdLnPsE]\s+(?!--\s)\S+|-(?![IdLnPsE]\s+(?!--\s)\S)[A-Za-z0-9]+|--[\w-]+(?:=\S+)?))*${END_OF_OPTIONS}`,
  String.raw`nice(?:\s+(?:-n\s+\S+|-\d+|--adjustment=\S+))*${END_OF_OPTIONS}`,
  String.raw`node(?:\.exe)?(?:\s+-\S+)*`,
  String.raw`cmd(?:\.exe)?(?:\s+\/[a-bd-jl-zA-BD-JL-Z](?::\S*)?)*\s+\/[cCkK]`,
  String.raw`(?:pwsh|powershell)(?:\.exe)?(?:\s+-(?![cC](?:ommand)?\b)[A-Za-z]+(?:\s+(?!-)[^\s"']\S*)?)*\s+-[cC](?:ommand)?`,
]
  .map((l) => `(?:${l})`)
  .join('|');
const LAUNCHER_RUN = String.raw`(?:${LAUNCHER})\s+`;
const STEP_HEAD = String.raw`(?:^|[;&|(\n]|\b(?:then|do)\s)\s*(?:${LAUNCHER_RUN})*`;
// B8-2: `ravenseat queue <step>` (ravenseat.mjs routes it to queue.mjs) is the same step.
const STEP_PROGRAM = /(?:["']?[^\s"';&|()]*[\\/])?(?:ravenseat(?:\.mjs|\.cmd)?|queue\.mjs)["']?\s+(?:queue\s+)?(fill|start|merge|receive|resume|approve|triage|batch\s+pack|wait)\b/;
const STEP = new RegExp(STEP_HEAD + STEP_PROGRAM.source);
const PROGRAM_END = /(?:^|[\\/])(?:ravenseat(?:\.mjs|\.cmd)?|queue\.mjs)$/;
function unquotedText(command) {
  return command.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, (span) => {
    const inner = span.slice(1, -1);
    return PROGRAM_END.test(inner) ? `"${inner.replace(/\s/g, '_')}"` : 'q';
  });
}
function isQueueStep(command) {
  const text = String(command || '');
  let m = STEP.exec(unquotedText(text));
  // sh -c, pwsh -Command or cmd /c "<script>": the quoted script is a command line of its own.
  for (const s of m ? [] : text.matchAll(/(?:^|\s)(?:-c|-Command|\/c)\s+("(?:[^"\\]|\\.)*"|'[^']*')/gi)) {
    m = STEP.exec(unquotedText(s[1].slice(1, -1)));
    if (m) break;
  }
  return m ? m[1].replace(/\s+/g, ' ') : null;
}

// An Agent call that starts queue work: a track, a reviewer or triage (plugin-scoped or bare).
function isQueueAgent(subagentType) {
  return /^(?:ravenseat:)?(?:track(?:-d)?|reviewer(?:-[a-z]+)?|triage)$/.test(String(subagentType || ''));
}

function denyReason(p, step) {
  const quote = String(p.text || '').replace(/\s+/g, ' ').slice(0, 300);
  return (
    `OWNER FIRST: ${p.waiting ? 'a queued message (from the owner or a scheduled prompt) is waiting to be read' : 'the owner wrote at ' + p.at + ' and has no answer yet'}` +
    ` ("${quote}"). ${step} waits: ${p.waiting ? 'end this turn so the message comes in, then answer it' : 'answer the owner in plain text first'}.` +
    ' A queue the owner stopped stays stopped until they say otherwise.' +
    // OWNER-FIRST-SETTINGS-1 (owner 16.12): the one allowed next step, then the setting that turns the hold off.
    ` The one next step: ${p.waiting ? 'end this turn, answer the message in plain text' : 'write the answer to the owner in plain text'}, then run the step once.` +
    (p.waiting ? '' : ` ${SAME_MESSAGE_LINE}`) +
    ` ${OWNER_FIRST_LINE}`
  );
}

/**
 * OWNER-YES-1 (FR-99, FR-116, FR-118): an answer written in an EARLIER message of the same turn is in the transcript
 * and lets the step run (ownerPending above). Text in the SAME message as the tool call is not: Claude Code writes that
 * message to the transcript only after PreToolUse (FR-86; 17.12 rows: the "Got it" text block was stamped before both
 * approve calls and still unread by both hooks). So the hold says how to go on without a second answer.
 */
const SAME_MESSAGE_LINE =
  'An answer written in this same message before the call is not in the transcript yet (Claude Code adds it after this ' +
  'check): if it is already there, do not write it again; run the step alone as the next call, which then sees it.';

/** OWNER-FIRST-SETTINGS-1: the last line of every OWNER-FIRST deny, the default and how to change it. */
const OWNER_FIRST_LINE =
  'I held queue steps until you get an answer (ownerFirst.enabled on). To change it: ravenseat settings set ownerFirst.enabled off.';

/**
 * OWNER-ACK (owner 11.12): a message from the owner that has come in (not one still waiting in the input queue) gets
 * a visible receipt before any other tool call. Since COMMS-FORMAT-1 (below) the receipt is the answer itself, or, when
 * no answer can come yet, one short line of what happens and when; never a separate line saying it was received. Owner: "Now I send in questions and there is no confirmation that you have seen them."
 *
 * ACK-HOOK-3 (owner 12.12: every receipt seen twice): Claude Code writes the text of the current assistant message to
 * the transcript only after PreToolUse (FR-86; the 12.12 transcript had 30+ denies whose message held a receipt line
 * stamped after the owner's message, so the line was not in the file when the hook read it). The hook therefore cannot
 * tell "receipt, then tool call" from "tool call alone", and denies the first call for a message once either way. The
 * reason says so: a receipt already written in this message counts, so the call is repeated without writing it again.
 *
 * COMMS-FORMAT-1 (owner 17.12: 158 of 1,247 messages opened with an empty "Received"/"Got it"): the answer itself is
 * the receipt. Only a reply that cannot answer yet gets one short line of what happens and when. OWNER FIRST (an
 * answer before queue steps) is unchanged.
 */
function ackReason(p, tool) {
  const quote = String(p.text || '').replace(/\s+/g, ' ').slice(0, 300);
  return (
    `OWNER ACK: the owner wrote at ${p.at} ("${quote}") and the transcript shows no receipt yet. If this message already` +
    ` has a line to the owner before ${tool || 'this tool call'}, it counts (the hook cannot see text from the current` +
    ' message): do NOT write it again, just repeat the call. Otherwise the answer itself is the receipt: answer the owner' +
    ' with no separate line saying it was received; only when you cannot answer yet, write one short line of what happens' +
    ' and when. This reminder comes once per owner message.'
  );
}

/**
 * TOKEN-2 (token review 13.12: 95 OWNER ACK denials, 58 of them a repeat of the identical call after the receipt was
 * already written): the mode of ownerQuestions.ack.
 *   off    no receipt rule (the default);
 *   remind the receipt reminder goes into the context of the owner's message (UserPromptSubmit, hook-context.mjs) and
 *          no tool call is ever denied for it;
 *   strict the first tool call after an owner message is denied once (OWNER-ACK, hook-owner-first.mjs);
 *   receipt code tells the owner itself that a message sent while the session works has come in (OWNER-RECEIPT-1,
 *          midTurnOwnerMessages below, hook-context.mjs), and each owner message tells the model to give one short
 *          reply that ends the turn (QUICK_REPLY below); nothing is denied.
 * `true` (the old on/off row) is strict, `false` and anything unknown are off. RAVENSEAT_OWNER_ACK overrides the file:
 * off, remind, strict, receipt, or on (= strict, the old word).
 * @param {unknown} value  ownerQuestions.ack from queue.config.json
 * @param {string | undefined} [env]  RAVENSEAT_OWNER_ACK
 * @returns {'off' | 'remind' | 'strict' | 'receipt'}
 */
function ackMode(value, env) {
  const pick = (v) => (v === true || v === 'strict' || v === 'on' ? 'strict' : v === 'remind' || v === 'receipt' ? v : v === 'off' || v === false ? 'off' : null);
  const fromEnv = typeof env === 'string' ? pick(env.trim().toLowerCase()) : null;
  if (fromEnv) return fromEnv;
  return pick(typeof value === 'string' ? value.trim().toLowerCase() : value) || 'off';
}

/** The receipt reminder of ack remind: one context line with the owner's message, given at prompt submit (no deny). */
const ACK_REMIND_LINE =
  'OWNER ACK (remind): this is a message from the owner. The answer itself is the receipt: when you answer it in this ' +
  'message, write no separate line saying it was received. Only when you cannot answer yet, start with one short line ' +
  'of what happens and when, once, before or with your first tool call.';

/**
 * QUICK-REPLY-1: how to answer an owner message with ack receipt. Text that ends the turn always reaches the owner as a
 * reply; text before a tool call is often stored only as a progress note.
 */
const QUICK_REPLY =
  'Answer in one short text and end the turn, no tool call in the same message: agents, merges and the pulse go on in ' +
  'the background and start the next turn. When nothing runs in the background, or the answer needs a lookup, do that ' +
  'step first, then answer. A larger request: say in one line what happens next, then do it next turn.';

/** OWNER-RECEIPT-1: the context line of ack receipt, given together with the receipt the owner sees. */
const ACK_RECEIPT_LINE =
  'OWNER RECEIPT: code has already confirmed to the owner that this message came in (check mark and time). Write no ' +
  `line saying it was received. ${QUICK_REPLY}`;

/** The context line of ack receipt for an owner message that got no receipt (an idle session). */
const ACK_IDLE_LINE = `QUICK REPLY (only when this message is from the owner): ${QUICK_REPLY}`;

/** The receipt the owner sees, the same in every language: a check mark, two words and the local time (HH:MM). */
function receiptLine(now = Date.now()) {
  const d = new Date(now);
  const two = (n) => String(n).padStart(2, '0');
  return `✓ Message received ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/**
 * QUICK-REPLY-1: is `prompt` the owner's own message, not one Claude Code queued by itself (a notification, a hand-back,
 * a REPL event, a loop or cron prompt)? A prompt that is word for word an enqueue row with text counts as Claude Code's:
 * a cron prompt whose CronCreate row has left the tail shows only there. Limit: the desktop app writes the owner's text
 * in that row too, so an owner message there can read as not the owner's (no instruction, never a wrong one).
 */
function isOwnerMessage(jsonlText, prompt) {
  const asked = String(prompt || '').trim();
  if (!asked || isSystemMessage(asked) || isLoopRow(asked) || isReplEvent(asked)) return false;
  return !String(jsonlText || '').split('\n').some((line) => {
    if (!/"enqueue"|"CronCreate"|"scheduled"/.test(line)) return false; // parse only the rows that can tell
    try {
      const e = JSON.parse(line);
      if (e.type === 'queue-operation') return e.operation === 'enqueue' && typeof e.content === 'string' && e.content.trim() === asked;
      return scheduledPrompts(e).some((p) => p.trim() === asked);
    } catch {
      return false; // the first line of a tail read is usually cut
    }
  });
}

/**
 * OWNER-RECEIPT-1: the owner messages that wait in the input queue while the session is in the middle of a turn, as their
 * enqueue times (ms, oldest first), for the UserPromptSubmit hook that runs for `prompt`. [] when the session is idle,
 * when `prompt` is not the owner's, or when the rows cannot tell: a missing receipt is better than a false one.
 *
 * Seen in a real session log (22.12, 123 mid-turn owner messages): Claude Code runs the hook when it hands the message
 * over at the next tool boundary, before it writes the message's `remove` row, so the enqueue row still stands alone and
 * the last assistant row is a tool call. An idle session's message is dequeued at once, after a finished turn. An
 * owner enqueue row has no content; Claude Code's own rows (a notification, a hand-back, a cron prompt) carry theirs, so
 * a prompt that is word for word such a row is never the owner's, also when its CronCreate row has left the tail.
 * Seen 31.12: in a turn, a `dequeue` row without text is the Poll tool taking one of Claude Code's own rows, so the oldest
 * of those goes and the owner's message keeps waiting.
 */
function midTurnOwnerMessages(jsonlText, { prompt, now = Date.now() } = {}) {
  const isSystem = (text) => isSystemMessage(text) || isLoopRow(text) || isReplEvent(text);
  if (!isOwnerMessage(jsonlText, prompt)) return [];
  // A time that does not parse gives `bad`, chosen so that the row never leads to a receipt.
  const timeOf = (stamp, bad) => {
    const t = Date.parse(stamp);
    return Number.isFinite(t) ? t : bad;
  };
  let queued = [];
  let working = false;
  const dropOwner = (gone) => {
    queued = queued.filter((q) => q.system || !gone(q));
  };
  for (const line of String(jsonlText || '').split('\n')) {
    if (line[0] !== '{') continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue; // the first line of a tail read is usually cut
    }
    if (e.type === 'queue-operation') {
      if (e.operation === 'enqueue') {
        const system = typeof e.content === 'string';
        queued.push({ at: timeOf(e.timestamp, 0), text: system ? e.content : null, system });
      } else if (e.operation === 'dequeue' && working && typeof e.content !== 'string' && queued.some((q) => q.system)) {
        queued.splice(queued.findIndex((q) => q.system), 1);
      } else if (e.operation === 'dequeue' || e.operation === 'remove') takeQueued(queued, e.content, isSystem);
      else if (e.operation === 'popAll') dropOwner(() => true); // fetched back into the input field
    } else if (e.isSidechain) continue;
    else if (e.type === 'user' && e.origin?.kind === 'human' && !e.isCompactSummary) {
      const at = timeOf(e.timestamp, Infinity);
      dropOwner((q) => !(q.at > at)); // a turn of its own took what was queued before it
      working = false;
    } else if (e.type === 'attachment' && e.attachment?.type === 'queued_command') {
      const at = timeOf(e.attachment.timestamp, -1);
      dropOwner((q) => q.at === at); // handed over; its remove row may be lost
    } else if (e.type === 'assistant' && e.isApiErrorMessage !== true && Array.isArray(e.message?.content)) {
      working = e.message.stop_reason === 'tool_use' || e.message.content.some((c) => c?.type === 'tool_use');
    }
  }
  return working ? queued.filter((q) => !q.system && now - q.at <= QUEUED_MAX_MS).map((q) => q.at) : [];
}

module.exports = {
  QUEUED_MAX_MS, takeQueued, ownerPending, isQueueStep, isQueueAgent, denyReason, ackReason, ackMode, ACK_REMIND_LINE,
  ACK_RECEIPT_LINE, ACK_IDLE_LINE, receiptLine, isOwnerMessage, midTurnOwnerMessages, OWNER_FIRST_LINE, SAME_MESSAGE_LINE,
};
