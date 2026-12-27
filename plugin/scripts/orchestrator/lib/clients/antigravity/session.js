// =============================================================
// clients/antigravity/session.js: an Antigravity conversation's transcript, read for one thing: what the owner wrote in it
// (AGY-OWNER-APP-1). The file is <home>/.gemini/<app>/brain/<conversation id>/.system_generated/logs/transcript_full.jsonl (or
// transcript.jsonl); <app> is "antigravity" for the desktop app and "antigravity-cli" for the terminal, and both count.
//
//   readTail(file)               the end of the file as Claude Code's transcript rows, so approval/transcript.js reads the owner's line
//                                with its own rules, as for Codex (../codex/session.js, whose row reader this uses)
//   isSession(file)              is it such a file, by its path? A file in any other folder has no owner line
//   isOwn(file, id)              is it the transcript of this conversation? The hook asks it (policyAntigravity.js decide)
//   inRecords(file)              does this path lie in the folder of any such transcript? No file tool writes there (policyAntigravity.js)
//   ownFile({ env, home, cwd })  the transcript of the conversation this command runs in, or null
//   ranHere(file, args, at)      did that conversation itself ask for this command, at or after the time `at`?
//
// Who wrote a row is Antigravity's word, never the text's: type USER_INPUT with source USER_EXPLICIT is the person's. Any other row
// that is not the model's or the system's, and one that does not parse, has a writer nobody knows: then no older line counts
// either. A system message is not the owner's and takes the question before it away. The text may stand in <USER_REQUEST> tags with
// the client's own additions after them; only the text inside is read, and tags in any other form make the row unclear.
//
// ownFile: Antigravity gives each command its conversation's id (ANTIGRAVITY_CONVERSATION_ID, in the conversations skill it
// ships). A caller can write another id there, so ranHere asks for the command in that very conversation, after the owner's
// line: another conversation's yes opens nothing. Never for a run Ravenseat started (its mark in the environment), a subagent (a
// root id that is not its own) or a command in a linked worktree, where builders work, also one started by hand from `pick`.
// The home folder is the operating system's answer; ANTIGRAVITY_GEMINI_DIR and the like are the caller's words and not read.
//
// Limits: a layer, not a wall: an agent with an open shell can write a file into that folder. The prompt of `agy -p` is the same
// row as typed text, so a conversation an agent starts on its own (agy -p, a workflow, the local conversations service) counts
// the prompt it was given as the owner's words, in that conversation. So does a conversation of the owner's that a program resumes
// with `agy -p`: the prompt it sends is a row like the ones the owner typed there, and nothing in the row tells them apart. Measured on agy 1.6.4 by Antigravity itself, not by us: the
// folders, the types and sources of the rows, and that a subagent's transcript has no USER_INPUT row. Read in the files agy
// ships: `content` holds the model's text, `tool_calls` its calls, and the names of the variables. Not measured: whether the tags stand
// in the file, that the variables reach a command, and that the call is in the file before the command starts. Any of them wrong
// means no line, so the board stays.
// Used by: approval/transcript.js, approval/hostOwner.js, ./policyAntigravity.js. Tested in antigravitySession.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ID, UNKNOWN, rowsOf, plain } = require('../codex/session.js');

/** The app folders under .gemini: the desktop app and the terminal. */
const APPS = Object.freeze(['antigravity', 'antigravity-cli']);
/** The names of the transcript, the whole one first. */
const NAMES = Object.freeze(['transcript_full.jsonl', 'transcript.jsonl']);
/** Everything the client puts around or after the person's text stands in one of these tags. */
const TAG = /<\/?(?:USER_REQUEST|ADDITIONAL_METADATA|USER_SETTINGS_CHANGE)>/;

const logsOf = (home, app, id) => path.join(home, '.gemini', app, 'brain', id, '.system_generated', 'logs');

/** The conversation whose transcript this path is, or null. */
function conversationOf(file) {
  if (typeof file !== 'string' || !file) return null;
  const parts = path.resolve(file).split(path.sep).slice(-7);
  const [, app, , id] = parts;
  if (!APPS.includes(app) || !ID.test(id) || !NAMES.includes(parts.at(-1))) return null;
  return path.dirname(parts.join(path.sep)) === logsOf('', app, id) ? id : null;
}
const isSession = (file) => conversationOf(file) !== null;
const isOwn = (file, id) => typeof id === 'string' && conversationOf(file) === id;

/** The folder Antigravity keeps its record of a conversation in, in a path with "/". In any case, on every platform: never looser than the file system. */
const RECORDS = new RegExp(`/\\.gemini/(?:${APPS.join('|')})/brain/[^/]+/\\.system_generated(?:/|$)`, 'i');
/** As written and with links resolved (lib/pathKey.js keys), so a link to that folder counts. */
const inRecords = (file) => require('../../pathKey.js').keys(file).some((form) => RECORDS.test(form));

/** The person's words in a row's content, or null when it is not clear which they are. */
function wordsOf(content) {
  if (typeof content !== 'string') return null;
  if (!TAG.test(content)) return content;
  const [before, rest, more] = content.split('<USER_REQUEST>');
  if (before.trim() || rest === undefined || more !== undefined) return null;
  const [words, after, again] = rest.split('</USER_REQUEST>');
  if (after === undefined || again !== undefined || TAG.test(words)) return null;
  return !after.trim() || /^<([A-Z_]+)>[\s\S]*<\/[A-Z_]+>$/.test(after.trim()) ? words.trim() : null;
}

/** One row as Claude Code writes it, or null for one that says nothing about the owner's line. */
function asRow(row) {
  if (!row || typeof row !== 'object') return UNKNOWN;
  const { type, source, content, created_at: timestamp } = row;
  if (type === 'USER_INPUT' || !['MODEL', 'SYSTEM'].includes(source)) {
    const words = type === 'USER_INPUT' && source === 'USER_EXPLICIT' ? wordsOf(content) : null;
    return words === null ? { ...UNKNOWN, timestamp } : { type: 'user', origin: { kind: 'human' }, timestamp, message: { content: words } };
  }
  if (type === 'CHECKPOINT') return { type: 'system', subtype: 'compact_boundary' };
  if (source === 'SYSTEM') return { type: 'user', timestamp, message: { content: String(content ?? '') } };
  if (type !== 'PLANNER_RESPONSE' || typeof content !== 'string') return null;
  return { type: 'assistant', timestamp, message: { content: [{ type: 'text', text: content }] } };
}

/** The end of a transcript as clients/claude/transcript.js readTail gives one, or null when the file is no such transcript. */
function readTail(file) {
  if (!isSession(file)) return null;
  const text = rowsOf(file).map(asRow).filter(Boolean).map((row) => JSON.stringify(row)).join('\n');
  return { text, fromStart: true, size: text.length }; // no older part to look for scheduled prompts in
}

/** Is this a run Ravenseat started, a subagent, or a command in a linked worktree (a builder's)? One that cannot be told is. */
function isAgent(env, cwd) {
  const root = env.ANTIGRAVITY_ROOT_CONVERSATION_ID;
  if (env.RAVENSEAT_TASK_ID || require('../../ownerWait.js').isHelperRun(env) || (root && root !== env.ANTIGRAVITY_CONVERSATION_ID)) return true;
  const { gitTree, samePath } = require('../../projectRoot.js');
  const tree = gitTree(cwd);
  return tree !== null && !(tree.main && samePath(tree.top, tree.main));
}

/** The transcript of the conversation this command runs in, or null. One id in both folders: not known which, so none. */
function ownFile({ env = process.env, home = os.userInfo().homedir, cwd = process.cwd() } = {}) {
  const id = String(env.ANTIGRAVITY_CONVERSATION_ID ?? '');
  if (!ID.test(id) || isAgent(env, cwd)) return null;
  const found = APPS.map((app) => NAMES.map((name) => path.join(logsOf(home, app, id), name)).find((file) => fs.existsSync(file))).filter(Boolean);
  return found.length === 1 ? found[0] : null;
}

/** Every text in a value. */
const textsIn = (value) => (typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(textsIn) : []);

/** Is there a tool call with these words, in this order, in the conversation's own rows at or after `at` (ms)? */
function ranHere(file, args, at) {
  const words = plain(args.join(' '));
  if (!words.trim() || !Number.isFinite(at)) return false;
  return rowsOf(file).some((row) => {
    if (row?.type !== 'PLANNER_RESPONSE' || row.source !== 'MODEL') return false;
    const time = Date.parse(row.created_at);
    return Number.isFinite(time) && time >= at && textsIn(row.tool_calls).some((text) => plain(text).includes(words));
  });
}

module.exports = { isSession, isOwn, inRecords, readTail, ownFile, ranHere };
