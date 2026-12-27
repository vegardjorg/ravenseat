// =============================================================
// clients/codex/session.js: Codex's session file (<home>/.codex/sessions/<year>/<month>/<day>/rollout-<time>-<thread id>.jsonl),
// read for one thing: what the owner wrote in it (SELF-ACCESS-1).
//
//   readTail(file)          the end of the file as Claude Code's transcript rows, so approval/transcript.js reads the owner's line
//                           with its own rules; null when the file is no session of a person (codex exec, a subagent)
//   isSession(file)         is it a Codex session file at all?
//   isAgent(env, cwd)       is this command a builder's or a reviewer's? git's own pre-push asks it (lib/hostPush.cjs)
//   ownFile({ env, home })  the file of the session this command runs in, or null
//   ranHere(file, args, at) did that session itself ask for this command, at or after the time `at`?
//
// Who wrote a user row is Codex's word, never the text's: every part has provenance "user", the row has an input order, and its
// turn was started from the terminal, the desktop composer or the phone (TYPED). Anything else that says "user" (a turn
// `codex queue` or a schedule started, a turn whose start is not in the part read, a row that does not parse) is a row nobody
// knows the writer of: then no older line counts either. One exception: a `codex queue` turn that is WAKE_TEXT and nothing else
// is the queue's own wake message. It is left out, so it is no owner line and takes none away. Text Codex adds itself is not the
// owner's, and takes away the question before it.
//
// ownFile: Codex gives each command its thread id (CODEX_THREAD_ID). A caller can write another id there, so ranHere asks for the
// command in that very session, after the owner's line: another session's yes, or a made-up id, opens nothing. The home folder is
// the operating system's answer and CODEX_HOME is not read, since both variables are the caller's words; with Codex's folder
// elsewhere there is no file, and the owner answers on the board.
//
// Limits: a layer, not a wall: an agent with an open shell can write a file into the sessions folder. Measured in session files
// of Codex 0.179: a desktop turn is "composer", a terminal turn is "user" (source cli, and vscode for a terminal on a shared
// server), and one `codex queue` sent to an idle session is "queue". Accepted limit: "user" does not say who gave the text, so a
// prompt given on the command line (`codex "<text>"`), also by a program, counts like typed text. Not measured: which mark a
// message has that `codex queue` sends while a turn runs. Not tried in a real run: that the thread id reaches a command, and that
// the call is in the file before the command starts; either of them wrong means no line, so the board stays.
// Used by: approval/transcript.js, approval/hostOwner.js, lib/hostPush.cjs, ../antigravity/session.js. Tested in: tests/orchestrator/lib/__tests__/codexSession.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** How much of the end is read, and of the start (its first row says what kind of session it is). */
const TAIL = 8 * 1024 * 1024;
const HEAD = 1024 * 1024;
/** The sessions a person writes in; codex exec is "exec", and a subagent's source is an object. */
const PERSON = new Set(['vscode', 'cli']);
/** The marks taken as the person's: a terminal turn (also a prompt on the command line, see Limits), the desktop, the phone. */
const TYPED = new Set(['user', 'composer', 'remote_android']);
/** The one message the queue sends with `codex queue` to wake an idle session. Its sender uses this constant: any other text hides the owner's line. */
const WAKE_TEXT = 'Ravenseat: the queue changed. Run ravenseat pulse-check.';
const THREAD_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** A human row whose text approval/transcript.js reads as "not known who wrote it" (its hand-back text). */
const UNKNOWN = Object.freeze({ type: 'user', origin: { kind: 'human' }, message: { content: '[Subagent hand-back]' } });

/** The payload of the file's first row when it is a session's, or null. */
function metaOf(file) {
  let fd = null;
  try {
    fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(HEAD);
    const text = head.toString('utf8', 0, fs.readSync(fd, head, 0, HEAD, 0));
    const row = JSON.parse(text.split('\n', 1)[0]);
    return row?.type === 'session_meta' && row.payload ? row.payload : null;
  } catch {
    return null; // error-ignored: no session file that can be read, so no owner line
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}
const isSession = (file) => metaOf(file) !== null;

/** The rows at the end of the file; null for one that does not parse. A row the read cut at its start is left out. */
function rowsOf(file) {
  const tail = require('../claude/transcript.js').readTail(file, TAIL);
  if (!tail) return [null];
  return tail.text
    .split('\n')
    .slice(tail.fromStart ? 0 : 1)
    .filter((line) => line.trim())
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null; // error-ignored: the caller reads null as a row nobody knows the writer of
      }
    });
}

const textOf = (content, type) => (Array.isArray(content) ? content : []).filter((c) => c?.type === type && typeof c.text === 'string').map((c) => ({ type: 'text', text: c.text }));

/** One user message as a transcript row, or null for the folder and instruction text Codex adds to a turn and for the queue's wake message. */
function userRow(row, turns) {
  const { payload } = row;
  const meta = payload.internal_chat_message_metadata_passthrough ?? {};
  const from = Array.isArray(meta.content_item_metadata) ? meta.content_item_metadata.map((m) => m?.provenance?.type) : [];
  const kinds = Array.isArray(meta.content_item_kinds) ? meta.content_item_kinds : [];
  if (from.length && !from.includes('user')) {
    const setting = from.every((type) => type === 'agents_md') || (kinds.length > 0 && kinds.every((kind) => kind === 'environments.environment_context'));
    return setting ? null : { type: 'user', timestamp: row.timestamp, message: { content: textOf(payload.content, 'input_text') } };
  }
  const turn = turns.get(meta.turn_id);
  if (turn?.turn_trigger === 'queue' && payload.content?.length === 1 && textOf(payload.content, 'input_text')[0]?.text === WAKE_TEXT) return null;
  const typed =
    from.length > 0 && from.length === payload.content?.length && from.every((type) => type === 'user') &&
    row.metadata?.user_input_order !== undefined && turn !== undefined && TYPED.has(turn.turn_trigger) && turn.initiating_agent_path === null;
  if (!typed) return { ...UNKNOWN, timestamp: row.timestamp };
  return { type: 'user', origin: { kind: 'human' }, uuid: payload.id, timestamp: row.timestamp, message: { content: textOf(payload.content, 'input_text') } };
}

/** The session's rows as Claude Code writes them: the owner's and the session's own texts, and where a compaction was. */
function asTranscript(rows) {
  const turns = new Map();
  return rows.flatMap((row) => {
    if (!row || typeof row !== 'object') return [UNKNOWN];
    const payload = row.payload ?? {};
    if (row.type === 'event_msg' && payload.type === 'task_started') turns.set(payload.turn_id, payload.turn_attribution ?? {});
    if (row.type === 'compacted') return [{ type: 'system', subtype: 'compact_boundary' }];
    if (row.type !== 'response_item' || payload.type !== 'message') return [];
    if (payload.role === 'user') return [userRow(row, turns)].filter(Boolean);
    if (payload.role !== 'assistant') return [];
    return [{ type: 'assistant', timestamp: row.timestamp, message: { id: payload.id, content: textOf(payload.content, 'output_text') } }];
  });
}

/** The end of a session file as clients/claude/transcript.js readTail gives a transcript's, or null when no person writes in it. */
function readTail(file) {
  if (!PERSON.has(metaOf(file)?.source)) return null;
  const text = asTranscript(rowsOf(file)).map((row) => JSON.stringify(row)).join('\n');
  return { text, fromStart: true, size: text.length }; // no older part to look for scheduled prompts in: a turn says what started it
}

/**
 * Is this a run Ravenseat started, or a command in a linked worktree (a builder's)? The one rule for every client's reader. A
 * folder where no git repo is found is no linked worktree, so there the marks in the environment alone count.
 */
function isAgent(env, cwd) {
  if (env.RAVENSEAT_TASK_ID || require('../../ownerWait.js').isHelperRun(env)) return true;
  const { gitTree, samePath } = require('../../projectRoot.js');
  const tree = gitTree(cwd);
  return tree !== null && !samePath(tree.top, tree.main);
}

/** The session file of the thread this command runs in, or null. Two files with one id: not known which, so none. */
function ownFile({ env = process.env, home = os.userInfo().homedir } = {}) {
  const id = String(env.CODEX_THREAD_ID ?? '');
  if (!THREAD_ID.test(id)) return null;
  const folder = path.join(home, '.codex', 'sessions');
  try {
    const found = fs.readdirSync(folder, { recursive: true }).map(String).filter((name) => name.toLowerCase().endsWith(`-${id.toLowerCase()}.jsonl`));
    return found.length === 1 ? path.join(folder, found[0]) : null;
  } catch {
    return null; // error-ignored: no folder that can be read, so no file
  }
}

/** A text as its letters and digits in lower case, one space between: the same for each way a shell or a program quotes it. */
const plain = (text) => ` ${String(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;

/** Is there a tool call with these words, in this order, in the session's own rows at or after `at` (ms)? */
function ranHere(file, args, at) {
  const words = plain(args.join(' '));
  if (!words.trim() || !Number.isFinite(at)) return false;
  return rowsOf(file).some((row) => {
    if (row?.type !== 'response_item' || !/_call$/.test(row.payload?.type ?? '')) return false;
    const time = Date.parse(row.timestamp);
    if (!Number.isFinite(time) || time < at) return false;
    const { input, arguments: given, action } = row.payload;
    return [input, given, Array.isArray(action?.command) ? action.command.join(' ') : null].some((text) => typeof text === 'string' && plain(text).includes(words));
  });
}

// ID, UNKNOWN, rowsOf and plain: for ../antigravity/session.js, which reads its own rows by the same rules. It uses isAgent too.
module.exports = { WAKE_TEXT, isSession, isAgent, readTail, ownFile, ranHere, ID: THREAD_ID, UNKNOWN, rowsOf, plain };
