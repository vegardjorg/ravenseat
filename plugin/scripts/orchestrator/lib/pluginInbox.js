// =============================================================
// pluginInbox.js: the one path that takes a message from the owner's own paired chat user, through a plugin, back into the
// queue as the owner's (PLUGIN-INBOX-1, owner 23.12). The user-facing reference is plugin/docs/queue/plugins.md.
//
// WHAT COMES IN: a plugin with the power "owner-answer" may print { inbox: [{ messageId, from, code, choice or text }],
// cursor } for a batch. The plugin only carries it: the core finds the question by its code, compares `from` with the paired
// id and runs the command, as an argument list. The core trusts the plugin to report the sender correctly.
//
// WHAT A MESSAGE CAN DO, and nothing else (planOf): answer an open question, approve a proposed task, add a task as a
// proposal, pause new starts, resume, ask for the status. NEVER a push, a setting or a protected file: no command here can.
// Nor does what an answer or an approval carries with it, which the message in the chat does not show: under the queue lock
// `resolve` asks chatRefusal (a held command line of away mode, a file grant) and `approve` asks approveRefusal (the task's
// files and its done command), and both leave a protected file, a whole folder and a command to the board (forBoard). An answer
// in plain text always goes through: it is marked as from a chat in the mission, and a file only it names is not given for that
// (autoAgreed.js chatAnswer, also in a pack and a rest task). A task approved in chat is agreed work, so later the grant rules
// can give it guard files, and protected files its mission names, without a question; reviewer-security checks them. Only the
// files that are always asked about (CI, settings, the push guard, secrets) wait: the approval is recorded as "owner in chat (...)", and those need exactly "owner"
// (lib/grantDecision.js ownerApproved). The chat shows the title of a task, not its mission.
//
// WHO: `ravenseat plugins pair <name>` makes a code that lasts PAIR_MS; the sender of the message that holds it is the paired
// user. The next pair replaces that user, unpair and removing the plugin (lib/pluginFetch.js removePlugin) end it, and without
// the power nothing is accepted.
// CODES: the pump gives each question.opened and each proposed task it sends to such a plugin a random code (withCodes). It
// holds for that question or task as it was, with everything a yes to it gives (subject): answered, gone or changed, and the
// code is dead. An event that says something else than the queue does when it is sent gets none (stillTrue).
//
// STATE: <data folder>/plugin-inbox.json, per plugin: a hash of the pair code, the paired id, the cursor, the codes, the used message
// ids, the tries and the replies the plugin has not got. Read and written under plugin-inbox.lock, for a moment at a time: never while
// a command runs (up to 60 s) or a pair code is hashed, so pair, unpair and the other plugins do not wait for one. Two readers with the
// same message give one answer, since one plugin's messages are taken under a lock of its own, plugin-inbox-<name>.lock. What was read
// before a command can be old after it, so each change reads the file again and is only for the user who sent the message.
// A file that cannot be read accepts nothing until the next pair.
// A MESSAGE ID is used once: it is marked when the message is settled. When the command fails it is not marked and the cursor
// stays, so the plugin gives it again, TRIES_MAX times at most, and the messages after it wait for it. A command that saved before it was stopped is done (savedBy).
// REPLIES go to the plugin with its next batch. Their text is written here: no path, no link, no key, no command output.
//
// Used by: lib/userHookPowers.js (applySync), lib/pluginPump.js, lib/pluginFetch.js, cli/owner.mjs, cli/pluginCommand.mjs. Tested in
// tests/orchestrator/lib/__tests__/pluginInbox.test.ts.
// =============================================================
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { parseJson } = require('./stateFile.js');

const FILE = 'plugin-inbox.json';
const LOCK_NAME = 'plugin-inbox.lock';
const WORD = 'owner-answer';
/** Set by run() on the one command it starts: "<plugin>:<message id>". It only takes rights away (chatRefusal); without --by owner it names nobody. */
const CHAT_ENV = 'RAVENSEAT_CHAT';
/** The exit codes of a command that chatRefusal stopped: a new try would give the same. */
const EXIT_REFUSED = 20;
const EXIT_ANSWERED = 21;

const PAIR_MS = 10 * 60_000;
const TRIES_MAX = 3;
const MESSAGES_MAX = 50;
const USED_MAX = 500;
const CODES_MAX = 500;
const REPLIES_MAX = 50;
const ID_MAX = 128;
const TEXT_MAX = 2000;
const CURSOR_MAX = 512;
const LOCK_WAIT_MS = 5_000;
/** After a command: what it did must be noted, or the message could be acted on twice. */
const SETTLE_WAIT_MS = 30_000;

/** Without 0, O, 1, I and L: the owner may type it. */
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const CODE_LENGTH = 8;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => (isObject(o) && Object.hasOwn(o, k) ? o[k] : undefined);
const UHP = () => require('./userHookPowers.js');

/** A new random code. */
const newCode = () => Array.from({ length: CODE_LENGTH }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');
/** A code as the owner may have typed it: any case, with spaces or a dash inside. */
const asCode = (v) => (typeof v === 'string' ? v.replace(/[\s-]+/g, '').toUpperCase() : '');

// ---- The state file --------------------------------------------------------------------------------------------------------

/** The whole state. No file: empty. A file that cannot be read or is not ours throws. */
function readAll(folder) {
  let text;
  try {
    text = fs.readFileSync(path.join(folder, FILE), 'utf8');
  } catch (e) {
    if (e?.code === 'ENOENT') return { plugins: {} };
    throw e;
  }
  const all = parseJson(text);
  if (!isObject(all) || !isObject(all.plugins)) throw new Error(`${FILE} is damaged`);
  return all;
}

const EMPTY = Object.freeze({ pair: null, paired: null, cursor: null, codes: {}, used: [], tries: {}, replies: [] });

/** One plugin's part, with every field there. */
function partOf(all, name) {
  const p = own(all.plugins, name);
  const o = isObject(p) ? p : {};
  return {
    pair: isObject(o.pair) ? o.pair : null,
    paired: typeof o.paired === 'string' && o.paired ? o.paired : null,
    cursor: o.cursor ?? null,
    codes: isObject(o.codes) ? o.codes : {},
    used: Array.isArray(o.used) ? o.used : [],
    tries: isObject(o.tries) ? o.tries : {},
    replies: Array.isArray(o.replies) ? o.replies : [],
  };
}

function writeAll(folder, all) {
  require('./store/fileBackend.js').writeText(path.join(folder, FILE), `${JSON.stringify(all, null, 1)}\n`, { mode: 0o600 });
}

/** A lock was not free in time. */
class Busy extends Error {}

/** fn under the lock; { ok: false } when it is not free. file: another lock than the one of the state file. */
function locked(folder, fn, { waitMs = LOCK_WAIT_MS, file = LOCK_NAME } = {}) {
  const QL = require('./queueLock.js');
  fs.mkdirSync(folder, { recursive: true });
  const lock = path.join(folder, file);
  const got = QL.acquire(lock, { waitMs, meta: { command: 'plugin inbox' } });
  if (!got.ok) return { ok: false };
  try {
    return { ok: true, value: fn() };
  } finally {
    QL.release(lock, got.me);
  }
}

/** Changes one plugin's part under the lock. fresh: a damaged file is started again (pair and unpair, the owner's own). */
function change(folder, name, fn, { fresh = false, waitMs } = {}) {
  return locked(folder, () => {
    let all;
    try {
      all = readAll(folder);
    } catch (e) {
      if (!fresh) throw e;
      all = { plugins: {} };
    }
    const part = partOf(all, name);
    const before = JSON.stringify(own(all.plugins, name));
    const value = fn(part);
    // The reader comes here at every look for messages: nothing new, no write.
    if (JSON.stringify(part) === before) return value;
    all.plugins[name] = part;
    writeAll(folder, all);
    return value;
  }, { waitMs });
}

// ---- Pairing ---------------------------------------------------------------------------------------------------------------

/** The hash of a pair code. Slow on purpose: a code is short, and a fast hash of it could be tried through while it lasts. */
const pairHash = (code, salt) => crypto.scryptSync(code, salt, 32).toString('hex');

/** Makes the code the owner sends to the bot. The file has only its hash. The user paired now stays until the new one has sent it. */
function pair(folder, name, { now = Date.now() } = {}) {
  const code = newCode();
  const salt = crypto.randomBytes(16).toString('hex');
  const made = { salt, hash: pairHash(code, salt), until: new Date(now + PAIR_MS).toISOString() };
  const r = change(folder, name, (p) => (p.pair = made), { fresh: true });
  return r.ok ? { ok: true, code } : { ok: false };
}

/** Forgets the paired user, the code and everything kept for the plugin. was: there was a user or a code. */
function unpair(folder, name) {
  const r = change(
    folder,
    name,
    (p) => {
      const was = Boolean(p.paired || p.pair);
      Object.assign(p, structuredClone(EMPTY));
      return was;
    },
    { fresh: true },
  );
  return r.ok ? { ok: true, was: r.value } : { ok: false };
}

/** unpair for a plugin that is removed: true when nothing of it is left. Writes nothing when there was nothing. */
function forget(folder, name) {
  try {
    if (own(readAll(folder).plugins, name) === undefined) return true;
  } catch {
    // error-ignored: unpair reads it again under the lock
  }
  return unpair(folder, name).ok;
}

const pairOpen = (p, now) => {
  const until = Date.parse(p.pair?.until ?? '');
  return Number.isFinite(until) && now < until && typeof p.pair.hash === 'string' && typeof p.pair.salt === 'string';
};

/** Does the message hold the open pair code? Only a word shaped as a code is hashed. */
const holdsPairCode = (p, m) =>
  [...new Set([m.code, m.text?.replace(/^\/start\s+/i, '')].map(asCode))].some((x) => x.length === CODE_LENGTH && [...x].every((c) => ALPHABET.includes(c)) && pairHash(x, p.pair.salt) === p.pair.hash);

/** Is there someone to listen to: a paired user or an open pair code? The pump then asks the plugin for messages. */
function listens(folder, name, now = Date.now()) {
  try {
    const p = partOf(readAll(folder), name);
    return Boolean(p.paired) || pairOpen(p, now);
  } catch {
    return false; // error-ignored: a damaged file accepts nothing (apply says so)
  }
}

// ---- What a plugin gets ------------------------------------------------------------------------------------------------------

/**
 * What a yes to a question or a task gives besides its text, so its mark holds these too: the grant of an answer (its actions, or
 * the command in if_yes for the recommended choice: questionActions.js effectiveActions), and the task's files, done command and terms.
 */
const QUESTION_MARK = ['text', 'choices', 'actions', 'if_yes', 'recommendation'];
const FILE_FIELDS = ['owned_files', 'shared_patch', 'hotspot_patch'];
const TASK_MARK = ['title', 'mission', 'bonus', 'acceptance', 'done_when', 'added_at', ...FILE_FIELDS];

/** What a code stands for, as it is now: { state, mark }. state: open, answered or gone. mark: a hash of what was asked. */
function subject(queue, kind, id) {
  const hash = (o, fields) => crypto.createHash('sha256').update(JSON.stringify(fields.map((f) => o[f] ?? null))).digest('hex');
  if (kind === 'question') {
    const q = own(queue?.question, id);
    if ((queue?.resolved ?? []).includes(id) || own(queue?.resolutions, id)?.answer != null) return { state: 'answered', mark: null };
    return isObject(q) ? { state: 'open', mark: hash(q, QUESTION_MARK) } : { state: 'gone', mark: null };
  }
  const o = (queue?.tasks ?? []).find((x) => x?.id === id);
  if (!o) return { state: 'gone', mark: null };
  return o.status === 'proposed' ? { state: 'open', mark: hash(o, TASK_MARK) } : { state: 'answered', mark: null };
}

/** Keeps at most `max` codes: the dead ones go first, then the oldest. */
function trimCodes(codes, queue, max = CODES_MAX) {
  const all = Object.entries(codes);
  const dead = all.filter(([, c]) => subject(queue, c.kind, c.id).state !== 'open');
  const drop = new Set([...dead, ...all.filter((x) => !dead.includes(x))].slice(0, Math.max(0, all.length - max)).map(([k]) => k));
  return Object.fromEntries(all.filter(([k]) => !drop.has(k)));
}

/** Can this id stand in a command: the queue has it, so only one that would be read as an option cannot. */
const canName = (id) => typeof id === 'string' && id !== '' && !id.startsWith('-');

/** What an event asks for that a message can answer: { kind, id }, or null. */
function asks(e) {
  const kind = e.name === 'question.opened' ? 'question' : e.name === 'task.created' && e.data?.status === 'proposed' ? 'task' : null;
  const id = kind === 'question' ? e.data?.question : e.task;
  return kind && canName(id) ? { kind, id } : null;
}

/**
 * Which of these events still say what the queue says now, as a function of the event. An event was read earlier than it is
 * sent (it waited, or it is sent again), and a code on a text the owner should not see any more would answer another question.
 * The reader's own comparison builds the data again (lib/queueDiff.js), so both are cut and redacted in the same way.
 */
function stillTrue(events, queue) {
  const wanted = events.map(asks).filter(Boolean);
  if (!wanted.length || !Array.isArray(queue?.tasks)) return () => false;
  const { diff } = require('./queueDiff.js');
  const seen = { queue, plans: null, mark: 'now' };
  const { copy } = diff(null, seen);
  const ids = (kind) => new Set(wanted.filter((x) => x.kind === kind).map((x) => x.id));
  const [tasks, questions] = [ids('task'), ids('question')];
  const before = { ...copy, mark: '', tasks: Object.fromEntries(Object.entries(copy.tasks).filter(([id]) => !tasks.has(id))), open: copy.open.filter((id) => !questions.has(id)) };
  const key = (e) => JSON.stringify([asks(e), e.data]);
  const now = new Set(diff(before, seen).events.filter(asks).map(key));
  return (e) => now.has(key(e));
}

/**
 * The events with a code on each open question and proposed task, and the `inbox` of the batch: { paired, cursor, replies }.
 * A batch that is sent again has the same codes. No code when the queue says something else now than the event does (stillTrue).
 * null when the state could not be read or saved: the batch goes without.
 */
function forBatch(folder, name, events, queue) {
  try {
    const r = change(folder, name, (p) => {
      const same = p.paired ? stillTrue(events, queue) : () => false;
      const coded = events.map((e) => {
        if (!same(e)) return e;
        const { kind, id } = asks(e);
        const s = subject(queue, kind, id);
        if (s.state !== 'open') return e;
        let code = Object.keys(p.codes).find((k) => p.codes[k].kind === kind && p.codes[k].id === id && p.codes[k].mark === s.mark);
        if (!code) {
          code = newCode();
          p.codes[code] = { kind, id, mark: s.mark };
        }
        return { ...e, data: { ...e.data, code } };
      });
      p.codes = trimCodes(p.codes, queue);
      return { events: coded, inbox: { paired: Boolean(p.paired), cursor: p.cursor, replies: p.replies.map((x) => ({ ...x })) } };
    });
    return r.ok ? r.value : null;
  } catch {
    return null; // error-ignored: apply logs a damaged file when a message comes
  }
}

/** The plugin has got these replies (its run ended well), so they are not sent again. */
function repliesSent(folder, name, sent) {
  if (!sent?.length) return;
  try {
    const got = new Set(sent.map((x) => JSON.stringify(x)));
    change(folder, name, (p) => (p.replies = p.replies.filter((x) => !got.has(JSON.stringify(x)))));
  } catch {
    // error-ignored: the plugin gets them once more
  }
}

// ---- Reading what a plugin returned ------------------------------------------------------------------------------------------

const idText = (v) => {
  const s = typeof v === 'number' && Number.isSafeInteger(v) ? String(v) : typeof v === 'string' ? v : '';
  return s && s.length <= ID_MAX && s === s.trim() && !/[\p{Cc}\p{Cf}]/u.test(s) ? s : null;
};

/** The inbox of a parsed answer: { list, cursor, problem }. list null: there is none, or it is wrong (problem). */
function readInbox(obj) {
  if (!('inbox' in obj)) return { list: null, cursor: undefined, problem: null };
  const { inbox, cursor } = obj;
  const okCursor = cursor === undefined || cursor === null || Number.isSafeInteger(cursor) || (typeof cursor === 'string' && cursor.length <= CURSOR_MAX);
  if (!Array.isArray(inbox) || inbox.length > MESSAGES_MAX || !okCursor)
    return { list: null, cursor: undefined, problem: `inbox must be a list of at most ${MESSAGES_MAX} messages, with a cursor of at most ${CURSOR_MAX} characters (the whole answer was dropped)` };
  return { list: inbox, cursor, problem: null };
}

/** One message with its fields checked, or null. from null: it was not given. */
function readMessage(m) {
  if (!isObject(m)) return null;
  const said = (v) => v === undefined || v === null || Number.isSafeInteger(v) || (typeof v === 'string' && v.length <= TEXT_MAX);
  const id = idText(m.messageId);
  if (!id || !said(m.code) || !said(m.choice) || !said(m.text)) return null;
  const text = (v) => (v === undefined || v === null ? null : String(v).trim() || null);
  return { id, from: idText(m.from), code: text(m.code), choice: text(m.choice), text: text(m.text) };
}

/** The queue in one line, for a status question. Counts only. */
function statusText(queue) {
  const n = (...s) => (queue?.tasks ?? []).filter((o) => s.includes(o?.status)).length;
  const open = require('./queueDiff.js').openQuestionIds(queue).length;
  return `Running ${n('running', 'review', 'picked')}, waiting ${n('waiting')}, proposed ${n('proposed')}, open questions ${open}.${isObject(queue?.drain) ? ' New starts are paused.' : ''}`;
}

/** Is the answer or the approval that stands in the queue the one of this message? c: { kind, id }. */
function savedBy(queue, c, from) {
  if (c.kind === 'task') return (queue?.tasks ?? []).some((o) => o?.id === c.id && o.status !== 'proposed' && o.approved_by === whoText(from));
  const via = own(queue?.resolutions, c.id)?.via;
  return isObject(via) && via.service === from.service && via.messageId === from.messageId;
}

const APPROVES = new Set(['approve', 'approved', 'yes', 'y', 'ja', 'ok', '1']);

/**
 * The one thing a message asks for (pure): { args, reply } to run, { reply } for an answer without a command, or
 * { refuse, result, reply }. args is a queue command; a text from the message never stands where an option is read.
 */
function planOf(m, { codes, queue, name }) {
  const no = (refuse, result, reply) => ({ refuse, result, reply });
  const clean = (v) => UHP().cleanText(v, TEXT_MAX);
  if (m.code) {
    const c = own(codes, asCode(m.code));
    const old = () => no('the code is unknown or old', 'unknown-code', 'That code is unknown or old. Nothing was changed.');
    if (!isObject(c) || !canName(c.id)) return old();
    const reply = c.kind === 'task' ? `Approved ${c.id}.` : `Answered ${c.id}.`;
    // Its own command saved and was stopped after that, or the reader was ended before it noted the message.
    if (savedBy(queue, c, { service: name, messageId: m.id })) return { what: `${c.kind === 'task' ? 'approve' : 'resolve'} ${c.id}`, reply };
    const s = subject(queue, c.kind, c.id);
    if (s.state === 'answered') return no(`${c.id} has its answer already`, 'answered', 'That was answered already. Nothing was changed.');
    if (s.state !== 'open' || s.mark !== c.mark) return old();
    const said = m.choice ?? m.text;
    if (!said) return no('the message has no choice and no text', 'empty', 'The answer is empty. Nothing was changed.');
    if (c.kind === 'task')
      return APPROVES.has(said.toLowerCase())
        ? { args: ['approve', c.id, '--by', 'owner'], reply }
        : no(`only an approval can be sent for ${c.id}`, 'refused', 'A proposed task can only be approved here. Nothing was changed.');
    const q = queue.question[c.id];
    const pick = require('./logic/questions.js').pickChoice(q, said);
    if (!pick.error) {
      const at = Array.isArray(q.choices) ? q.choices.indexOf(pick.choice) : -1;
      return { args: ['resolve', c.id, '--choice', String(Math.max(at, 0) + 1), '--by', 'owner'], reply };
    }
    if (m.choice) return no(`${c.id} has no such choice`, 'refused', 'That is not one of the choices. Nothing was changed.');
    const text = clean(said);
    // The space in front: the CLI looks for its options among all words, so a text that is one must not be equal to it.
    return text ? { args: ['resolve', c.id, '--answer', ` ${text}`, '--by', 'owner'], reply } : no('the text is empty', 'empty', 'The answer is empty. Nothing was changed.');
  }
  const text = m.text ?? '';
  const word = /^\/?(pause|resume|status)$/i.exec(text)?.[1].toLowerCase();
  if (word === 'pause') return { args: ['pause', '--drain', '--reason', `Paused in chat (${name})`, '--by', 'owner'], reply: 'New starts are paused.' };
  if (word === 'resume') return { args: ['resume'], reply: 'New starts are on again.' };
  if (word === 'status') return { reply: statusText(queue) };
  const add = /^\/?add(?::|\s)\s*(\S[\s\S]*)$/i.exec(text)?.[1];
  if (add) {
    const [first, ...rest] = add.split(/\r?\n/);
    const title = UHP().cleanText(first, 200);
    if (title) {
      const mission = rest.map(clean).filter(Boolean).join('\n') || title;
      // From the message, so a second try after a command that saved and then failed finds the task. With the text: another bot
      // under the same name may count its messages from the start again.
      const id = `CHAT-${[...crypto.createHash('sha256').update(JSON.stringify([name, m.id, title, mission])).digest().subarray(0, CODE_LENGTH)].map((b) => ALPHABET[b % ALPHABET.length]).join('')}`;
      if ((queue?.tasks ?? []).some((o) => o?.id === id)) return { what: 'add', reply: `Added ${id} as a proposal.` };
      // domain and class: `add` needs them outside lite mode. content_min null: a message says nothing about the size, and a made-up
      // one could stop the add (as lib/githubIssues.js taskFor).
      const task = { id, title, mission, domain: 'chat', class: 'K', content_min: null, feature: 'Chat', added_by: whoText({ service: name, messageId: m.id }) };
      return { args: ['add', '--proposed', '--json', JSON.stringify(task)], reply: `Added ${id} as a proposal.` };
    }
  }
  return no('it asks for something a message cannot do', 'refused', 'That cannot be done from here. Nothing was changed.');
}

// ---- Doing it ----------------------------------------------------------------------------------------------------------------

/**
 * One queue command as the owner. Not in the plugin's name (lib/pluginActions.js would record it as the plugin's), so the
 * environment is the reader's own with the chain, which keeps the plugin from being sent what its message caused.
 */
function run(args, { root, name, messageId, env = process.env, spawn = require('node:child_process').spawnSync }) {
  const PE = require('./pluginEvents.js');
  const clean = require('./pluginPump.js').readerEnv(env);
  delete clean.RAVENSEAT_OWNER_SAID;
  const chain = PE.nextChain(env[PE.CHAIN_ENV] ?? '', name);
  try {
    return spawn(process.execPath, [path.join(__dirname, '..', 'queue.mjs'), ...args], {
      cwd: root,
      env: { ...clean, [PE.CHAIN_ENV]: chain, [CHAT_ENV]: `${name}:${messageId}` },
      encoding: 'utf8',
      windowsHide: true,
      timeout: 60_000,
    });
  } catch (e) {
    return { status: null, stderr: String(e?.message ?? e) };
  }
}

/** The queue as it is now, or null. */
function readQueue(folder) {
  try {
    const q = parseJson(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8'));
    return isObject(q) ? q : null;
  } catch {
    return null; // error-ignored: the message is tried again
  }
}

/**
 * Takes the messages a plugin returned, in order. Every message that is not done gets one hooks.log line, which never holds the
 * sender or the text; the ones that wait for an earlier one get theirs when they are given again. Never throws.
 * @param {{ name: string, plugin?: string, may?: string[]|null }} entry
 * @param {{ list: unknown[], cursor?: string|number|null }} inbox readInbox's
 * @param {{ root: string, folder: string, log?: (row: object) => void, runOne?: Function, queueOf?: () => object|null, now?: () => number, env?: object, waitMs?: number }} o
 *   waitMs: how long it waits for the inbox (LOCK_WAIT_MS)
 * @returns {{ lines: string[], changed: number }}
 */
function apply(entry, { list, cursor }, o) {
  const { root, folder, now = Date.now, env = process.env } = o;
  const name = entry.plugin ?? entry.name;
  const lines = [];
  let changed = 0;
  const say = (result, detail) => {
    lines.push(detail);
    o.log?.(UHP().powerRow({ event: 'inbox', hook: name, power: WORD, result, detail, now: now() }));
  };
  if (!list.length && cursor === undefined) return { lines, changed };
  if (!UHP().hasPower(entry.may, WORD)) {
    if (list.length) say('power-refused', `${name} returned messages, but its may list has no "${WORD}": nothing changed`);
    return { lines, changed };
  }
  const runOne = o.runOne ?? ((args, at) => run(args, { root, env, ...at }));
  const free = (r) => {
    if (!r.ok) throw new Busy();
    return r.value;
  };
  const read = () => free(locked(folder, () => partOf(readAll(folder), name), { waitMs: o.waitMs }));
  let user; // the paired user, as this run knows it
  // The command that was done while its message is not noted yet. The message then comes again: an answer, an approval and an
  // add are recognised by their own mark in the queue (planOf), while a pause or a resume is done once more.
  let unnoted = null;
  const one = (raw) => {
    const m = readMessage(raw);
    const refused = (why) => say('power-refused', `a message from ${name} was dropped: ${why}. Nothing was changed`);
    if (!m) return refused('it is damaged or too long'), true;
    if (!m.from) return refused('it has no sender'), true;
    const p = read();
    if (pairOpen(p, now()) && holdsPairCode(p, m)) {
      const paired = free(change(folder, name, (q) => {
        if (q.pair?.hash !== p.pair.hash) return false;
        // A new user starts with nothing of the one before: the old codes and message ids were that user's.
        if (q.paired !== m.from) Object.assign(q, { codes: {}, used: [], tries: {}, replies: [] });
        q.paired = m.from;
        q.pair = null;
        settle(q, m.id, 'paired', 'You are paired. Your answers here count as yours.');
        return true;
      }, { waitMs: o.waitMs }));
      if (!paired) return one(raw); // the code was taken back or replaced while it was hashed
      user = m.from;
      say('power', `${name} is paired with the sender of a message`);
      return true;
    }
    /** Notes what came of the message, unless its user was unpaired or replaced meanwhile: then nothing of it is kept. */
    const note = (fn) => free(change(folder, name, (q) => (q.paired === m.from ? fn(q) : undefined), { waitMs: SETTLE_WAIT_MS }));
    const done = (result, text) => note((q) => settle(q, m.id, result, text));
    if (!p.paired) return refused('no user is paired'), true;
    if (m.from !== p.paired) return refused('the sender is not the paired user'), true;
    if (p.used.includes(m.id)) return refused('its message id is used'), true;
    const planNow = () => {
      const queue = (o.queueOf ?? (() => readQueue(folder)))();
      return queue ? planOf(m, { codes: p.codes, queue, name }) : { args: null, unread: true };
    };
    const plan = planNow();
    if (plan.refuse) {
      done(plan.result, plan.reply);
      return refused(plan.refuse), true;
    }
    const r = plan.unread ? { status: null } : plan.args ? runOne(plan.args, { name, messageId: m.id }) : { status: 0 };
    const what = plan.args ? plan.args.slice(0, plan.args[0] === 'add' || plan.args[0] === 'resume' ? 1 : 2).join(' ') : (plan.what ?? 'status');
    // A command that was stopped at its time limit may have saved first: then the queue has this message's own change.
    if (r?.status === 0 || (plan.args && planNow().what)) {
      if (plan.args) unnoted = `${what} was done for the paired user of ${name} (message ${m.id})`;
      done('done', plan.reply);
      unnoted = null;
      changed += plan.args ? 1 : 0;
      say('power', `${what}: done for the paired user of ${name} (message ${m.id})`);
      return true;
    }
    if (r?.status === EXIT_ANSWERED || r?.status === EXIT_REFUSED) {
      const late = r.status === EXIT_ANSWERED;
      done(late ? 'answered' : 'refused', late ? 'That was answered already. Nothing was changed.' : 'That cannot be answered from here: use the board. Nothing was changed.');
      return refused(late ? `${what} came after another answer` : `${what} is not for a message`), true;
    }
    const tries = note((q) => {
      const n = (Number(own(q.tries, m.id)) || 0) + 1;
      q.tries[m.id] = n;
      if (n >= TRIES_MAX) settle(q, m.id, 'failed', 'It could not be done. Use the board.');
      return n;
    });
    // tries undefined: the user was unpaired or replaced, so nobody waits for it.
    const last = !(tries < TRIES_MAX);
    say('power-failed', `${what} for a message from ${name} failed (${tries ?? 1} of ${TRIES_MAX})${last ? ', given up' : ', tried again when the plugin gives the message again'}`);
    return last;
  };
  try {
    free(locked(folder, () => {
      const first = read();
      user = first.paired;
      // Stops at the first message that is to be given again, so the ones after it are not done before it. The cursor stays then.
      const settled = list.every((raw) => one(raw));
      // Unpaired or paired anew meanwhile: the cursor is that one's.
      if (settled && cursor !== undefined && cursor !== first.cursor) free(change(folder, name, (q) => void (q.paired === user && (q.cursor = cursor)), { waitMs: o.waitMs }));
    }, { waitMs: o.waitMs, file: `plugin-inbox-${name.replace(/[^\w-]/g, '_')}.lock` }));
  } catch (e) {
    if (unnoted) {
      changed += 1;
      say('power-failed', `${unnoted}, but that could not be noted (${e instanceof Busy ? 'another process has the inbox' : (e?.code ?? 'damaged')}): the message may come again, and a pause or resume is then done again`);
    }
    if (e instanceof Busy) say('power-failed', `${unnoted ? 'the other' : 'the'} messages of ${name} wait: another process has the inbox`);
    else say('power-failed', `the messages of ${name} were dropped: ${FILE} could not be read or saved (${e?.code ?? 'damaged'}). Pair again: ravenseat plugins pair ${name}`);
  }
  return { lines, changed };
}

/** The message is done with: its id is used, and the plugin is told with its next batch. */
function settle(p, messageId, result, text) {
  p.used = [...p.used, messageId].slice(-USED_MAX);
  delete p.tries[messageId];
  p.replies = [...p.replies, { messageId, result, text }].slice(-REPLIES_MAX);
}

// ---- In the queue command the message became (cli/owner.mjs) -------------------------------------------------------------------

/** { service, messageId } when a message started this command, else null. */
function chatOf(env = process.env) {
  const [, service, messageId] = /^([a-z0-9][a-z0-9-]*):(.+)$/s.exec(env[CHAT_ENV] ?? '') ?? [];
  return service && idText(messageId) ? { service, messageId } : null;
}

/** Who did it, in one text: "owner in chat (telegram, message 12)". Never equal to "owner", see the top of the file. */
const whoText = ({ service, messageId }) => `owner in chat (${service}, message ${messageId})`;

/**
 * The first of these files that only a yes on the board gives, or null: a protected one (also a migration or a secret), a whole
 * folder, since an owned folder passes the merge guard before what it covers is looked at (ownedFilesAdd.js mustConfirm), and a
 * path that cannot be read. An ordinary file is none.
 */
function forBoard(files, protectedPaths) {
  const { hardReason } = require('./grantDecision.js');
  const { isProtected, norm } = require('./ownedFilesAdd.js');
  const no = (f) => {
    const s = typeof f === 'string' ? norm(f) : '';
    return !s || s.endsWith('/') || isProtected(s, protectedPaths) || Boolean(hardReason(s, protectedPaths));
  };
  return files.find(no) ?? null;
}

/**
 * Why a message may not approve these tasks, asked under the queue lock: { line, code } or null. Pure. The task's event in the
 * chat shows neither its files nor its done command, so a yes there gives none that needs the owner to have seen it.
 * @param {object} queue @param {string[]} ids @param {{ protectedPaths?: string[] }} [o]
 */
function approveRefusal(queue, ids, { protectedPaths } = {}) {
  const no = (line, code = EXIT_REFUSED) => ({ line: `Nothing approved: ${line}`, code });
  const [id] = ids;
  const { state } = subject(queue, 'task', id);
  if (ids.length !== 1 || state === 'gone') return no('a message approves one proposed task');
  if (state === 'answered') return no(`${id} is not proposed any more.`, EXIT_ANSWERED);
  const task = queue.tasks.find((o) => o?.id === id);
  if (task.done_when != null) return no(`${id} has a done command. Approve it on the board.`);
  const lists = FILE_FIELDS.map((f) => task[f] ?? []);
  if (!lists.every(Array.isArray) || forBoard(lists.flat(), protectedPaths) !== null) return no(`${id} gets a protected file or a whole folder. Approve it on the board.`);
  return null;
}

/**
 * Why a message may not give this answer, asked under the queue lock: { line, code } or null. Pure. The files the answer's own
 * text names are no reason: the answer is marked as from a chat in the mission, and the grant rules leave such a line out
 * (autoAgreed.js chatAnswer).
 * @param {object} queue @param {string[]} ids
 * @param {{ answer?: string|null, choice?: string|null, protectedPaths?: string[] }} o answer and choice as `resolve` was given them
 */
function chatRefusal(queue, ids, { answer = null, choice = null, protectedPaths } = {}) {
  const no = (line, code = EXIT_REFUSED) => ({ line: `Nothing resolved: ${line}`, code });
  const [id] = ids;
  const s = subject(queue, 'question', id);
  if (ids.length !== 1 || s.state === 'gone') return no('a message answers one open question');
  if (s.state === 'answered') return no(`${id} has its answer already.`, EXIT_ANSWERED);
  const q = queue.question[id];
  const QU = require('./logic/questions.js');
  // The answer as `resolve` will store it.
  const stored = String((choice != null ? QU.choiceAnswer(QU.pickChoice(q, choice).choice ?? '', answer) : answer) ?? '').trim().toLowerCase();
  if (/^ask-\d+$/.test(id) && stored.startsWith(require('./awayMode.js').RUN.toLowerCase())) return no(`${id} runs a held command line. Answer it on the board.`);
  const QACT = require('./questionActions.js');
  for (const c of Array.isArray(q.choices) ? q.choices : []) {
    if (typeof c !== 'string' || !stored.startsWith(c.trim().toLowerCase())) continue;
    const files = QACT.actionFor(q, c)?.addFiles ?? [];
    if (forBoard(files, protectedPaths) !== null || QACT.grantWithoutAction(q, c)) return no(`${id} gives a protected file or a whole folder. Answer it on the board.`);
  }
  return null;
}

module.exports = {
  FILE,
  WORD,
  CHAT_ENV,
  EXIT_REFUSED,
  EXIT_ANSWERED,
  PAIR_MS,
  TRIES_MAX,
  MESSAGES_MAX,
  USED_MAX,
  CODES_MAX,
  TEXT_MAX,
  pair,
  unpair,
  forget,
  listens,
  forBatch,
  repliesSent,
  readInbox,
  apply,
  run,
  chatOf,
  whoText,
  chatRefusal,
  approveRefusal,
};
