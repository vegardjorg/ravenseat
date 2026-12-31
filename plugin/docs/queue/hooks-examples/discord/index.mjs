// discord 1.1.0: each owner question as a Discord direct message, answered with a reply to it, and short news from the queue.
// How to set it up: plugin/docs/queue/plugins.md, "Discord". Plain Node 18+, no imports from Ravenseat: edit it freely.
//
// THREE KINDS OF RUNS:
//   a batch with events   only puts what is to be sent in the state file. No network, so a question is never lost when Discord is down.
//   a batch without       a look: sends what waits, then reads the new direct messages and prints the replies as { inbox, cursor }.
//                         Ravenseat decides what they do: it knows the paired user, the codes and the ids used. What came of them is in
//                         the next batch, as `replies`.
//   queue.idle            one message with counts only. It reads the state file, so it keeps quiet in a wait that Discord asked for, but
//                         never writes it, since a look may be running.
// It prints nothing but that, so it can answer as you within the list in plugins.md, and never push or run a command.
//
// NO GATEWAY: that needs a process that always runs. The channel is read with `after`, the last message that was handled.
// WHO: only the user you paired. Before that only what looks like a pair code is passed on. What a bot or a webhook wrote, also this bot,
// is never read as an answer. Every message is sent with all mentions off.
// WHAT IS AN ANSWER: a reply to the message of an open question. A message on its own never is, since it does not say which one it is for.
// ONCE: a message's id is used once by Ravenseat. How far the channel is read counts first when Ravenseat has saved the cursor
// printed with it (pending), so a reply it did not take is read again.
// ONE MESSAGE THAT FAILS never stops the others or the reading. It is tried again after them, and named in the log once.
// THE LIMITS come from Discord's own headers, for sending and reading apart. Without them the look fails, and Ravenseat waits longer each time.
//
// THE STATE is in .ravenseat/discord/state.json: Discord ids and the texts not yet sent or answered. The folder ignores itself in git.
//
// THE TOKEN comes from DISCORD_BOT_TOKEN. It is sent only in a header to discord.com, and no redirect is followed. No error of a request
// is ever printed: only the texts in LINES are, with the number of Discord's error or an id from the queue.
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ENV_TOKEN = 'DISCORD_BOT_TOKEN';
const ENV_USER = 'DISCORD_USER_ID';
const API = 'https://discord.com/api/v10';
const AGENT = 'DiscordBot (https://github.com/vegardjorg/ravenseat, 1.1.0)'; // Discord asks for this form

const RUN_MS = 33_000; // no request starts later than this in a run, under the 45 s in ravenseat-plugin.json
const SEND_MS = 12_000; // of that, for sending what waits
const REQUEST_MS = 5_000;
const FAILS_MAX = 2; // so many messages in a row that fail end the sending of a look
const TOLD_AFTER = 3; // a message that failed in so many looks where Discord answered other calls is named in the log
const NOTE_BAD = 5; // and a note is then given up after this many
const REFUSED_MS = 60_000; // the first wait after a refusal; it doubles each time, to an hour
const REFUSED_MAX_MS = 60 * 60_000;
const TOKEN_MS = 60 * 60_000; // a token Discord refused is not used again before this, unless it is changed
const WAITS_TOLD = 3; // so many 429s with less than WAITS_APART_MS between them are logged, once
const WAITS_APART_MS = 10 * 60_000;
const WAIT_LONG_S = 10 * 60; // one wait of this length is logged at once
const PAGE = 100; // the most Discord gives at once
const PAGES_BACK = 10;
const MESSAGES_MAX = 50; // as many messages as Ravenseat takes in one answer
const ANSWER_BYTES = 60_000; // under the 64 KB of one answer
const REPLY_MAX = 2_000; // the longest text Ravenseat takes
const TEXT_MAX = 1_900; // Discord takes 2,000
const NOTE_MAX = 1_000;
const ITEMS_MAX = 300;
const NOTES_MAX = 100;
const ASKED_MAX = 200;
const NEWS_LINES = 5; // more news than this is one line with counts
const TOLD_MAX = 500; // more than two for each of the 200 events of a batch, which can come again
const TITLES_MAX = 200;
const NO_EMBEDS = 1 << 2;
const SILENT = 1 << 12;

/** A plugin keeps the variables the background reader was started with. */
const RESTART = 'restart the background reader (see plugins.md).';

/** Everything that can be printed about a failure. hooks.log keeps 300 characters of a line. */
export const LINES = {
  down: (why) => `discord: Discord does not answer as it should (${why}). It is tried again by itself.`,
  token: () => `discord: Discord refuses the bot token. Reset it on the Bot page of your application, set ${ENV_TOKEN} to the new one, and ${RESTART}`,
  user: (why) => `discord: the bot cannot write to you (${why}). Be in one server together with the bot, allow direct messages from its members in the privacy settings of that server, and do not block the bot.`,
  who: (why) => `discord: ${ENV_USER} is not a user the bot can write to (${why}). Copy your own user ID again, and ${RESTART}`,
  other: () => `discord: ${ENV_USER} is not the user you paired, so nothing is sent. Run ravenseat plugins unpair discord, then pair again.`,
  refused: (why) => `discord: Discord refuses a request (${why}).`,
  item: (about, why) => `discord: Discord does not take the message about ${about} (${why}). Answer it on the board.`,
  news: (why) => `discord: Discord does not take a message with news from the queue (${why}). See the board.`,
  limit: () => 'discord: Discord keeps telling this bot to wait, so messages and answers come late. Use a bot for this project only.',
  long: (secs) => `discord: Discord asks this bot to wait ${Math.ceil(secs / 60)} minutes, so messages and answers come late. Until then, answer on the board.`,
  blocked: (why) => `discord: Discord's network blocks this bot's requests (${why}). It is tried again by itself. Until then, answer on the board.`,
  busy: () => 'discord: Discord asks to wait, and does not say how long. It is tried again by itself.',
  many: () => 'discord: more than 1,000 direct messages came at once, and the oldest of them were not read. If an answer is missing, reply again.',
  empty: () => 'discord: a direct message came without its text. If it had one, turn on Message Content Intent on the Bot page of your application.',
  noToken: () => `discord: ${ENV_TOKEN} is not set where the queue runs, or it is not a bot token. Set it, and ${RESTART}`,
  noUser: () => `discord: ${ENV_USER} is not set where the queue runs, or it is not a user ID (a long number). Set it, and ${RESTART}`,
  noPower: () => 'discord: it does not have the power owner-answer, so it can take no answer. Give it with: ravenseat plugins enable discord --may owner-answer',
  noBatch: () => 'discord: the input is not a batch of events or a queue.idle event.',
  state: () => 'discord: its state file could not be read or saved.',
};
const lineOf = (e) => (LINES[e.kind] ?? LINES.refused)(e.why);
const HOW_CHOICE = 'Reply to this message with a number, or with your own words.';
const HOW_ADVICE = 'Reply to this message with your answer, or with ok to take the recommendation.';
const HOW_TEXT = 'Reply to this message with your answer.';
const HELP = 'Each new question comes as a message of its own. To answer, reply to that message. Those already open are on the board.';
const GREETING = 'Ravenseat: to pair, run "ravenseat plugins pair discord" in your own terminal, and send the code it shows here.';
const NOT_A_REPLY = 'That is not a reply to an open question. Hold or right-click the message of the question, choose Reply, and write your answer.';
const ON_BOARD = 'Answer it on the board.';
const SOME_CUT = 'Some of this is cut. Read all of it on the board first.';

const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => (isMap(o) && Object.hasOwn(o, k) ? o[k] : undefined);
const isId = (v) => typeof v === 'string' && /^\d{1,20}$/.test(v);
/** Is the id a newer than b? They are 64-bit numbers as text, and a Number would lose the last digits. */
const isAfter = (a, b) => BigInt(a) > BigInt(b);

/** Text of at most max characters, with a mark where it was cut, and never half a character or a backslash without its sign. */
export function cut(v, max) {
  const text = String(v ?? '').trim();
  if (text.length <= max) return text;
  const part = text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '');
  return `${/\\*$/.exec(part)[0].length % 2 ? part.slice(0, -1) : part}…`;
}

/**
 * Text as Discord shows it when it is sent: Discord reads markdown, so __init__ would lose its underscores and ||x|| would be hidden. An
 * address is left as it is, since a backslash would become a part of it. Do this before the text is cut: it gets longer.
 */
const plain = (v) => String(v ?? '').trim().replace(/https?:\/\/[^\s<>|`*\\[\]]+|[\\*_~|[\]<>#`]/g, (s) => (s.length > 1 ? s : `\\${s}`));

// ---- The state file -------------------------------------------------------------------------------------------------------

/**
 * to: DISCORD_USER_ID as it was when the messages were sent. channel: the direct message channel with that user. me: the bot's own id.
 * after: the channel is read up to here. user: the paired user's id, or null. greeted: the message about pairing is sent or in notes.
 * items: code -> an open question: { about, text, how, choices, msg, nonce, tries, bad, at, told }, msg: its message, or null before it is sent.
 * notes: other messages to send: { text, re?, about?, greet?, news?, nonce, tries, bad, at, told }, re: the message it replies to. at: not before this time.
 * news: what one note tells, see takeNews. seen: the ids of the latest events that were read for news. titles: task id -> title.
 * tries: how often it failed; bad: in how many looks where Discord answered another call; told: it was named in the log;
 * walled: the log said that Discord's network blocked it, which says nothing about the message itself.
 * asked: message id -> { user, code } of a message Ravenseat has not answered yet. pending: { cursor, after } of the last answer. noted: the
 * newest message that got a note. taken: the replies of the last batch, as text: after a look that failed they come again.
 * wait: { send, read }: when a 429 ends. limited: the row of 429s: { n, at, line }, line: what the log says about it, or null. mark: a hash of
 * the token they are for. refused: { mark, at } of a token Discord refused. trouble: the line that was printed last. tell: lines to print once each.
 */
const EMPTY = {
  to: null, channel: null, me: null, after: null, user: null, greeted: false, items: {}, notes: [], asked: {}, pending: null, noted: null, taken: [],
  wait: { send: 0, read: 0 }, limited: null, mark: null, refused: null, trouble: null, tell: [], seen: [], titles: {},
};

function readState(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e?.code === 'ENOENT') return structuredClone(EMPTY);
    throw e;
  }
  let s;
  try {
    s = JSON.parse(text);
  } catch {
    s = null; // a damaged file is started again: the next reply from you says who you are
  }
  const id = (v) => (isId(v) ? v : null);
  const map = (v) => (isMap(v) ? v : null);
  const list = (v) => (Array.isArray(v) ? v : []);
  return {
    to: id(s?.to),
    channel: id(s?.channel),
    me: id(s?.me),
    after: id(s?.after),
    user: id(s?.user),
    greeted: s?.greeted === true,
    items: map(s?.items) ?? {},
    notes: list(s?.notes).filter(isMap),
    asked: map(s?.asked) ?? {},
    pending: isId(s?.pending?.after) ? s.pending : null,
    noted: id(s?.noted),
    taken: list(s?.taken),
    wait: { send: Number(s?.wait?.send) || 0, read: Number(s?.wait?.read) || 0 },
    limited: map(s?.limited),
    mark: typeof s?.mark === 'string' ? s.mark : null,
    refused: map(s?.refused),
    trouble: typeof s?.trouble === 'string' ? s.trouble : null,
    tell: list(s?.tell).filter((l) => typeof l === 'string'),
    seen: list(s?.seen),
    titles: map(s?.titles) ?? {},
  };
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** Writes the state with a rename, so a crash never leaves half a file. A rename on Windows can fail while someone reads. */
async function writeState(file, state, { rename, sleep }) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(path.join(dir, '.gitignore'))) fs.writeFileSync(path.join(dir, '.gitignore'), '*\n');
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(state, null, 1)}\n`, { mode: 0o600 });
    for (let i = 1; ; i += 1) {
      try {
        await rename(tmp, file);
        return;
      } catch (e) {
        if (i === 5 || !['EPERM', 'EBUSY', 'EACCES'].includes(e?.code)) throw e;
        await sleep(50 * i);
      }
    }
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

const newest = (map, max) => Object.fromEntries(Object.entries(map).slice(-max));

function trim(state) {
  state.items = newest(state.items, ITEMS_MAX);
  state.asked = newest(state.asked, ASKED_MAX);
  state.notes = state.notes.slice(-NOTES_MAX);
  state.seen = state.seen.slice(-TOLD_MAX);
  state.titles = newest(state.titles, TITLES_MAX);
}

// ---- What is shown --------------------------------------------------------------------------------------------------------

/** The part every message to send has. The nonce lets Discord drop the second of two tries when the answer to the first was lost. */
const unsent = () => ({ nonce: randomUUID().replace(/-/g, '').slice(0, 24), tries: 0, bad: 0, at: 0, told: false, walled: false });
const addNote = (state, note) => void state.notes.push({ ...note, text: cut(note.text, NOTE_MAX), ...unsent() });

/** The message of a question. The text is cut to what is left beside the choices, which are shown whole or not at all. */
export function questionText(task, d) {
  const choices = Array.isArray(d.choices) ? d.choices.map(plain) : [];
  const advice = typeof d.recommendation === 'string' ? plain(d.recommendation) : '';
  const best = choices.findIndex((c) => c.toLowerCase() === advice.toLowerCase());
  const how = choices.length ? HOW_CHOICE : advice ? HOW_ADVICE : HOW_TEXT;
  let short = false;
  const part = (all, max) => {
    const text = cut(all, max);
    short ||= text !== all;
    return text;
  };
  const head = `Question ${part(plain(d.question), 100)}${task ? ` (${part(plain(task), 100)})` : ''}`;
  let list = choices.map((c, i) => `${i + 1}. ${c}${i === best ? ' (recommended)' : ''}`).join('\n');
  if (list.length > 1_000) {
    list = 'The choices are too long to show here. Read them on the board.';
    short = true;
  }
  const recommended = advice && best < 0 ? `Recommended: ${part(advice, 300)}` : '';
  // 12: the line breaks between the parts.
  let room = TEXT_MAX - 12 - [head, list, recommended, SOME_CUT, how].join('').length;
  const text = part(plain(d.text), room);
  room -= text.length;
  let context = '';
  if (typeof d.context === 'string' && d.context.trim()) {
    if (room >= 40) context = part(plain(d.context), room);
    else short = true;
  }
  const blocks = [`${head}\n${text}`, list, recommended, context, short ? SOME_CUT : '', how];
  return { text: blocks.filter(Boolean).join('\n\n'), how, choices: choices.length };
}

function takeEvent(state, e) {
  const d = isMap(e?.data) ? e.data : {};
  if (!d.question) return;
  const about = String(d.question);
  if (e.name === 'question.answered') {
    state.notes = state.notes.filter((n) => n.about !== about);
    for (const [code, x] of Object.entries(state.items)) {
      if (x.about !== about) continue;
      delete state.items[code]; // one that was never sent is never shown
      if (x.msg) addNote(state, { text: d.answer ? `Answered: ${plain(d.answer)}` : 'Answered.', re: x.msg });
    }
  } else if (e.name === 'question.opened') {
    // Kept until it is sent. The same code is the same message, also when the event comes twice.
    if (typeof d.code === 'string' && /^[A-Z0-9]{4,20}$/.test(d.code)) {
      if (!own(state.items, d.code)) state.items[d.code] = { about, ...questionText(e.task, d), msg: null, ...unsent() };
    } else if (!state.notes.some((n) => n.about === about)) {
      // No code: it was changed before it was sent, so its text here is old.
      addNote(state, { about, text: `Question ${cut(plain(about), 100)} cannot be answered from here. ${ON_BOARD}` });
    }
  }
}

// ---- News from the queue --------------------------------------------------------------------------------------------------
// The texts are the same in the plugins telegram, slack and discord. They share no code, so change all three.

/** One line of text for a task's id or title, without markdown. */
const inLine = (v, max) => cut(plain(String(v ?? '').replace(/\s+/g, ' ')), max);

/** The message with the news: a line for each, or one line with counts when there are many. */
export function newsText(news) {
  if (news.length > NEWS_LINES) {
    const some = (kind, one, many) => {
      const n = news.filter((x) => x.kind === kind).length;
      return n ? `${n} ${n === 1 ? one : many}` : '';
    };
    const counts = [
      some('ready', 'task is ready for review', 'tasks are ready for review'), some('merge', 'merge is red', 'merges are red'), some('ci', 'CI run is red', 'CI runs are red'),
      some('proposed', 'task is proposed (approve it on the board)', 'tasks are proposed (approve them on the board)'),
    ];
    return `News from the queue: ${counts.filter(Boolean).join(', ')}. See the board.`;
  }
  const line = ({ kind, id, title }) => {
    if (kind === 'ci') return id ? `CI is red. The task that fixes it: ${inLine(id, 60)}` : 'CI is red.';
    const what = `${inLine(id, 60)}${title ? ` ${inLine(title, 80)}` : ''}`;
    if (kind === 'proposed') return `Proposed: ${what} (approve it on the board)`;
    return `${kind === 'ready' ? 'Ready for review' : 'Merge is red'}: ${what}`;
  };
  return news.map(line).join('\n');
}

const newsOf = (state) => state.notes.find((n) => n.news)?.news ?? [];

/**
 * What is not sent yet is one note, so it is one message also after a long time without an answer. A changed text gets a new nonce: with the
 * old one Discord would drop it when it took the first try and its answer was lost.
 */
function setNews(state, news) {
  const note = state.notes.find((n) => n.news);
  if (!news.length) state.notes = state.notes.filter((n) => n !== note);
  else if (note) Object.assign(note, { news, text: newsText(news), nonce: unsent().nonce });
  else addNote(state, { news, text: newsText(news) });
}

/**
 * Reads an event for news. News that is no longer true before it was sent goes. An event is read once: after a stop the reader can give
 * the same ones again. A second watch of a commit is another event about the same red CI, so its commit counts too.
 */
function takeNews(state, e) {
  if (!['task.created', 'task.status-changed', 'merge.red', 'merge.culprit', 'ci.finished'].includes(e?.name) || state.seen.includes(e.id)) return;
  if (e.id) state.seen.push(e.id);
  const d = isMap(e.data) ? e.data : {};
  const id = e.task ? String(e.task) : null;
  if (id && typeof d.title === 'string') {
    delete state.titles[id]; // it becomes the newest
    state.titles[id] = d.title.slice(0, 200);
  }
  const add = (kind) => setNews(state, [...newsOf(state).filter((n) => n.kind !== kind || n.id !== id), { kind, id, title: own(state.titles, id) ?? null }]);
  /** The text stays as it is, with its nonce, when nothing goes. */
  const drop = (gone) => newsOf(state).some(gone) && setNews(state, newsOf(state).filter((n) => !gone(n)));
  if (e.name === 'ci.finished') {
    const commit = `ci ${d.sha}`;
    if (d.verdict === 'green') drop((n) => n.kind === 'ci');
    if (d.verdict !== 'check' || state.seen.includes(commit)) return; // another failure than a check comes as a question
    if (d.sha) state.seen.push(commit);
    add('ci');
  } else if (id && e.name === 'task.created') {
    if (d.status === 'proposed') add('proposed');
  } else if (id && e.name === 'task.status-changed') {
    drop((n) => n.id === id && (['ready', 'proposed'].includes(n.kind) || (n.kind === 'merge' && ['done', 'cancelled'].includes(d.to))));
    if (d.to === 'review') add('ready');
  } else if (id) add('merge');
}

/** What came of a message. Only the paired user's messages get one, so its sender is the paired user. */
function takeReply(state, r) {
  const asked = own(state.asked, r?.messageId);
  delete state.asked[r?.messageId];
  if (!asked) return; // the state file was lost in between
  if (asked.user !== state.user) {
    if (state.user) Object.assign(state, { items: {}, notes: [] }); // another user is paired now, and the old codes are dead
    state.user = asked.user;
  }
  let text = plain(r.text);
  if (asked.code && ['done', 'answered', 'unknown-code'].includes(r.result)) delete state.items[asked.code];
  if (r.result === 'unknown-code') text += ' If it is still open, answer it on the board.';
  if (r.result === 'paired') text += `\n${HELP}`;
  if (text) addNote(state, { text, re: r.messageId });
}

/** Another channel: what is open is sent again there, and the old messages are left. */
function startAgain(state) {
  for (const x of Object.values(state.items)) Object.assign(x, { msg: null }, unsent());
  for (const n of state.notes) Object.assign(n, { re: null }, unsent());
  Object.assign(state, { channel: null, me: null, after: null, pending: null, noted: null, greeted: state.notes.some((n) => n.greet) });
}

/** Takes in what a batch says. The replies first: a question that was answered here is then not told about twice. */
function takeBatch(state, { events, inbox, to }) {
  if (to && state.to !== to) {
    startAgain(state);
    state.to = to;
  }
  if (inbox) {
    const p = state.pending;
    if (p && p.cursor === inbox.cursor && (!state.after || isAfter(p.after, state.after))) state.after = p.after;
    state.pending = null;
    if (!inbox.paired) Object.assign(state, { user: null, items: {}, notes: state.notes.filter((n) => n.greet) });
    const replies = Array.isArray(inbox.replies) ? inbox.replies : [];
    // A batch that failed comes again with the same replies. The whole reply is the key, and its messageId makes it unique.
    for (const r of replies) if (!state.taken.includes(JSON.stringify(r))) takeReply(state, r);
    state.taken = replies.map((r) => JSON.stringify(r));
    if (inbox.paired) Object.assign(state, { greeted: false, notes: state.notes.filter((n) => !n.greet) });
    else if (!state.greeted) {
      addNote(state, { text: GREETING, greet: true });
      state.greeted = true;
    }
  }
  if (inbox?.paired || (!inbox && state.user)) for (const e of events) {
    takeEvent(state, e);
    takeNews(state, e);
  }
  trim(state);
}

// ---- Discord -------------------------------------------------------------------------------------------------------------

/**
 * A request that did not work. kind: a key of LINES, 'message' (this message is not taken), 'channel' (it is not there for this bot) or 'wait'
 * (429) with `after` in seconds; all: for sending and reading both. It never holds the error itself.
 */
class Trouble extends Error {
  constructor(kind, { why = '', code = null, after = 0, all = false } = {}) {
    super(kind);
    Object.assign(this, { kind, why, code, after, all });
  }
}

/** What Discord's error codes mean here. Another one is about the message when one is sent, else 'refused'. */
const KINDS = {
  40001: 'token', 50014: 'token',
  50007: 'user', 50278: 'user', 10013: 'who', 50033: 'who',
  10003: 'channel', 50001: 'channel',
  50013: 'refused',
  40333: 'blocked', // by Cloudflare: it is about the client, not about the message
  20028: 'down', 40003: 'down', 40004: 'down', 130000: 'down',
};
/** The cause of a 'down' that has a code of its own, in words for the log. */
const CAUSES = {
  20028: 'its limit for writing is reached', 40003: 'direct messages are opened too fast',
  40004: 'sending is turned off for now', 130000: 'it is overloaded',
};
/** The codes that say that the text itself is not taken: moderation, a link, a form error, an empty message. The same text is not sent again. */
const TEXT_REFUSED = [200000, 240000, 50035, 50006];

/** The seconds an answer asks to wait, the longest it names, or null when it names none. */
export function waitOf(header, body) {
  const named = [header('retry-after'), header('x-ratelimit-reset-after'), body?.retry_after].filter((v) => v !== null && v !== undefined && v !== '');
  const secs = named.map(Number).filter((n) => Number.isFinite(n) && n >= 0);
  return secs.length ? Math.max(...secs) : null;
}

/**
 * One request. The wait before it is the one Discord named with its last answer on the same route.
 * @param {{ token: string, send: typeof fetch, now: () => number, sleep: Function, began: number, free: object, worked: boolean, failed: Array }} ctx free: when each route is free
 *   again; worked: Discord did what a call asked; failed: the messages that were not taken in this look
 * @param {'open'|'send'|'read'} route the limits are counted for each
 */
async function call(ctx, route, address, body = null) {
  if (ctx.now() - ctx.began >= RUN_MS) throw new Trouble('down', { why: 'no time left' });
  const left = (ctx.free[route] ?? 0) - ctx.now();
  if (left > 0) {
    if (ctx.now() + left - ctx.began >= (route === 'send' ? SEND_MS : RUN_MS)) throw new Trouble('wait', { after: left / 1000 });
    await ctx.sleep(left);
  }
  let status;
  let answer;
  let header;
  try {
    const r = await ctx.send(`${API}${address}`, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: `Bot ${ctx.token}`, 'user-agent': AGENT, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(REQUEST_MS),
    });
    status = r.status;
    header = (name) => r.headers?.get?.(name) ?? null;
    answer = await r.json().catch(() => null);
  } catch {
    throw new Trouble('down', { why: 'no answer' }); // the error itself is never kept: it could hold what was sent
  }
  if (status === 429) {
    const after = waitOf(header, answer);
    if (after === null) throw new Trouble('busy');
    // Without Discord's own body it is not one route's limit.
    throw new Trouble('wait', { after, all: route === 'open' || !isMap(answer) || answer.global === true || header('x-ratelimit-global') !== null });
  }
  if (header('x-ratelimit-remaining') === '0') ctx.free[route] = ctx.now() + (waitOf(header, null) ?? 0) * 1000;
  if (status >= 200 && status < 300 && answer !== null) {
    ctx.worked = true;
    return answer;
  }
  const code = Number.isSafeInteger(answer?.code) && answer.code > 0 ? answer.code : null;
  const why = CAUSES[code] ? `${CAUSES[code]}, ${code}` : code ? String(code) : `HTTP ${status}`;
  if (status === 401) throw new Trouble('token');
  if (code && KINDS[code]) throw new Trouble(KINDS[code], { why, code });
  if (status >= 500 || status < 300) throw new Trouble('down', { why });
  // Without a code it is not said to be about the message: a wall in front of Discord can answer so to everything.
  throw new Trouble(code && route === 'send' ? 'message' : 'refused', { why, code });
}

/** Opens the direct message channel, or gets the one there is. Only one with this user alone is used. */
async function openChannel(ctx, to) {
  const r = await call(ctx, 'open', '/users/@me/channels', { recipient_id: to });
  const alone = Array.isArray(r.recipients) && r.recipients.length === 1 && r.recipients[0]?.id === to;
  if (!isId(r.id) || r.type !== 1 || !alone) throw new Trouble('refused', { why: 'the channel is not a direct message with you' });
  return r.id;
}

/** Posts one message, as a reply to `re` when it is given. No text in it can mention anyone. Returns the message. */
async function post(ctx, channel, { text, nonce = null, re = null, silent = false }) {
  const r = await call(ctx, 'send', `/channels/${channel}/messages`, {
    content: text,
    allowed_mentions: { parse: [], replied_user: false },
    flags: NO_EMBEDS | (silent ? SILENT : 0),
    ...(nonce ? { nonce, enforce_nonce: true } : {}),
    ...(re ? { message_reference: { message_id: re, fail_if_not_exists: false } } : {}),
  });
  if (!isId(r.id)) throw new Trouble('down', { why: 'an answer without an id' });
  return r;
}

/** A line to print once. While it waits it is not added again. */
const tell = (state, line) => void (state.tell.includes(line) || state.tell.push(line));

const isOpen = (x) => x.msg !== null;

/** Discord does not take this message: named in the log once, and tried again after a wait that grows. */
function blame(state, x, why, now) {
  x.at = now + Math.min(REFUSED_MS * 2 ** (x.tries - 1), REFUSED_MAX_MS);
  if (!x.told) tell(state, x.news ? LINES.news(why) : LINES.item(x.about ? `question ${cut(x.about, 100)}` : 'an answer', why));
  x.told = true;
}

/** A message was not taken: it goes behind the others. When its text is the reason, a note about the question takes its place. */
function notTaken(ctx, state, key, x, e) {
  x.tries += 1;
  ctx.failed.push([x, e]); // is it the message or Discord? The end of the look knows
  if (e.kind !== 'message') return;
  ctx.worked = true;
  blame(state, x, e.why, ctx.now());
  if (key && TEXT_REFUSED.includes(e.code)) {
    delete state.items[key];
    addNote(state, { about: x.about, text: `A question cannot be shown here: Discord does not take its text. ${ON_BOARD}` });
  }
}

/** Sends what waits: the notes and the new questions, those that failed last. Each is saved as sent at once. */
async function sendWaiting(ctx, state) {
  const tried = new Set();
  for (let fails = 0; fails < FAILS_MAX; ) {
    const [next] = [...state.notes.map((x) => [null, x]), ...Object.entries(state.items).filter(([, x]) => !isOpen(x))]
      .filter(([, x]) => !tried.has(x) && !(x.at > ctx.now()))
      .sort(([, a], [, b]) => a.tries - b.tries);
    if (!next || ctx.now() - ctx.began >= SEND_MS) return;
    const [key, x] = next;
    tried.add(x);
    if (!state.channel) state.channel = await openChannel(ctx, state.to);
    try {
      const m = await post(ctx, state.channel, { text: x.text, nonce: x.nonce, re: x.re, silent: Boolean(x.re) });
      fails = 0;
      if (isId(m.author?.id)) state.me = m.author.id;
      // Nothing was open, so nothing was read: what you wrote in between was for no question.
      if (!state.after || (key && !Object.values(state.items).some(isOpen))) Object.assign(state, { after: m.id, pending: null });
      if (key) x.msg = m.id;
      else state.notes.splice(state.notes.indexOf(x), 1);
    } catch (e) {
      if (!(e instanceof Trouble) || !['down', 'refused', 'blocked', 'message'].includes(e.kind)) throw e;
      fails += 1;
      notTaken(ctx, state, key, x, e);
    }
    await ctx.save(state);
  }
}

// ---- What you write -------------------------------------------------------------------------------------------------------

/**
 * The messages after `state.after`, oldest first. Discord's pages do not say which come first when there are more than one page: the oldest or
 * the newest. So a full page is followed back until nothing is missing before it.
 */
async function readNew(ctx, state) {
  const page = async (query) => {
    const r = await call(ctx, 'read', `/channels/${state.channel}/messages?${new URLSearchParams({ ...query, limit: String(PAGE) })}`);
    if (!Array.isArray(r)) throw new Trouble('down', { why: 'an answer that is no list' });
    const list = r.filter((m) => isId(m?.id) && isAfter(m.id, state.after)).sort((a, b) => (isAfter(a.id, b.id) ? 1 : -1));
    return { list, full: r.length >= PAGE };
  };
  const first = await page({ after: state.after });
  let all = first.list;
  for (let i = 0, more = first.full; more && all.length && i < PAGES_BACK; i += 1) {
    const { list } = await page({ before: all[0].id });
    all = [...list, ...all];
    more = list.length >= PAGE;
    if (more && i === PAGES_BACK - 1) tell(state, LINES.many());
  }
  return all;
}

/** Does the text look like the code of `plugins pair` (8 characters)? Ravenseat checks if it is the one. */
const maybePairCode = (text) => /^[2-9A-HJKMNP-Z]{8}$/i.test(text.replace(/[\s-]+/g, ''));

/**
 * What one direct message is: { message } for Ravenseat, { note } to say, { empty } when its text is missing, or null when it is not from the
 * paired user.
 */
export function readMessage(m, state, paired) {
  const from = m.author?.id;
  // A bot or a webhook wrote it, also this one. Each sign is enough.
  if (!isId(from) || from === state.me || m.author.bot === true || m.webhook_id) return null;
  if (m.type !== 0 && m.type !== 19) return null; // a call, a pinned message
  const text = String(m.content ?? '').trim();
  const has = (v) => Array.isArray(v) && v.length > 0;
  const message = { messageId: m.id, from };
  const empty = !text && !has(m.attachments) && !has(m.sticker_items) && !m.poll && m.message_reference?.type !== 1;
  const known = state.user !== null;
  if (!paired || (known && from !== state.user)) return maybePairCode(text) ? { message: { ...message, text } } : !paired && empty ? { empty } : null;
  // Paired, but the state was lost: Ravenseat compares the sender, and its reply says that this is the one.
  const no = (why, more = {}) => (known ? { note: `${why} Nothing was changed.`, ...more } : null);
  const re = m.message_reference;
  const [code, item] = Object.entries(state.items).find(([, x]) => x.msg && x.msg === re?.message_id && (re.type ?? 0) === 0) ?? [];
  if (!item) return !re && maybePairCode(text) ? { message: { ...message, text } } : no(NOT_A_REPLY);
  if (empty) return no('That came without its text.', { empty });
  if (!text || has(m.attachments)) return no('Only plain text is read here.');
  if (text.length > REPLY_MAX) return no(`That is longer than ${REPLY_MAX} characters, the most that is read here.`);
  const number = /^(\d{1,9})[.)]?$/.exec(text)?.[1];
  // Without choices, Ravenseat takes a 1 as yes to the recommendation, and another number can be meant as a choice too.
  if (number && !item.choices) return no(`This question has no numbered choices. Reply ${item.how === HOW_ADVICE ? 'with ok to take the recommendation, or ' : ''}in words.`);
  // As a choice, so that a number that is not in the list is refused and never becomes the answer.
  return { message: { ...message, code, ...(number ? { choice: Number(number) } : { text }) } };
}

/** Reads the messages into the answer, as many as fit in it. The rest comes again: `after` is the last one read. */
function takeMessages(state, messages, got, paired) {
  for (const m of messages) {
    const r = readMessage(m, state, paired);
    if (r?.message) {
      const bytes = Buffer.byteLength(JSON.stringify(r.message)) + 1;
      if (got.inbox.length === MESSAGES_MAX || got.bytes + bytes > ANSWER_BYTES) return;
      got.bytes += bytes;
      got.inbox.push(r.message);
      state.asked[m.id] = { user: r.message.from, code: r.message.code ?? null };
    }
    // Read again after an answer that was lost, it gets no second note.
    if (!state.noted || isAfter(m.id, state.noted)) {
      if (r?.empty) tell(state, LINES.empty());
      if (r?.note) addNote(state, { text: r.note, re: m.id });
      if (r?.empty || r?.note) state.noted = m.id;
    }
    got.after = m.id;
  }
}

// ---- One run ---------------------------------------------------------------------------------------------------------------

/** Discord asks to wait: until when, and one line in a row of waits, when it keeps doing so or the wait is long. */
function noteWait(state, e, route, now) {
  const until = now + e.after * 1000;
  for (const r of e.all ? ['send', 'read'] : [route]) state.wait[r] = Math.max(state.wait[r], until);
  const row = state.limited && now - state.limited.at < WAITS_APART_MS ? state.limited : { n: 0, line: null };
  const line = row.line ?? (e.after >= WAIT_LONG_S ? LINES.long(e.after) : row.n + 1 >= WAITS_TOLD ? LINES.limit() : null);
  state.limited = { n: row.n + 1, at: Math.max(now, until), line };
  if (line && !row.line) tell(state, line);
}

const markOf = (token) => createHash('sha256').update(token).digest('hex').slice(0, 16);

/** One look: what waits is sent, then the channel is read. Returns what is printed, or null. */
async function look(ctx, state, { paired, cursor }) {
  const got = { inbox: [], bytes: 0, after: null };
  /** Runs one half of the look. A failure of the sending does not stop the reading. */
  const half = async (route, work) => {
    if (ctx.now() < state.wait[route]) return null;
    try {
      await work();
      return null;
    } catch (e) {
      if (!(e instanceof Trouble)) throw e;
      if (e.kind === 'wait') return noteWait(state, e, route, ctx.now()) ?? null;
      if (e.kind === 'token') state.refused = { mark: markOf(ctx.token), at: ctx.now() };
      return e;
    }
  };
  const read = async () => {
    // Paired and with nothing open there is nothing to answer.
    if (!state.channel || !state.after || (paired && !Object.values(state.items).some(isOpen))) return;
    takeMessages(state, await readNew(ctx, state), got, paired);
  };
  let trouble = null;
  for (let again = false; ; again = true) {
    trouble = await half('send', () => sendWaiting(ctx, state));
    if (!['token', 'channel'].includes(trouble?.kind)) trouble = (await half('read', read)) ?? trouble;
    if (trouble?.kind !== 'channel' || again) break;
    // The channel is not there for this bot: the token may be another bot's. It is opened again once, and then what is open is sent again.
    trouble = await half('send', async () => {
      const id = await openChannel(ctx, state.to);
      if (id !== state.channel) startAgain(state);
      if (!paired && !state.greeted) {
        addNote(state, { text: GREETING, greet: true });
        state.greeted = true;
      }
      state.channel = id;
    });
    if (trouble) break;
  }
  if (ctx.worked) {
    // Discord answered another call in this look, so it may be the message. After an outage it is not: one look says nothing.
    for (const [x, e] of ctx.failed) {
      if (e.kind === 'blocked') {
        if (!x.walled) tell(state, lineOf(e)); // it keeps its turn, and no message is blamed
        x.walled = true;
        continue;
      }
      x.bad += 1;
      if (e.kind !== 'message' && x.bad >= TOLD_AFTER) blame(state, x, e.why, ctx.now());
    }
    state.notes = state.notes.filter((n) => n.bad < NOTE_BAD || n.greet);
  } else if (ctx.failed.length) trouble ??= ctx.failed[0][1];
  trim(state);
  // What was read counts first. A failure is said by the next look, if it is still there.
  if (got.after === null) {
    if (trouble) throw trouble;
    return null;
  }
  const next = (Number.isSafeInteger(cursor) && cursor >= 0 ? cursor : 0) + 1;
  state.pending = { cursor: next, after: got.after };
  return { inbox: got.inbox, cursor: next };
}

/** The message when the queue is idle: counts only. */
export function idleText(e) {
  const n = Number(e?.counts?.waitingOnOwner);
  return `Ravenseat: the queue is idle, nothing active or startable.${Number.isInteger(n) && n > 0 ? ` ${n} question${n === 1 ? ' waits' : 's wait'} on you.` : ''}`;
}

/** Does Discord refuse this token? It is not used again before TOKEN_MS is over. */
const isRefused = (state, mark, now) => state.refused?.mark === mark && now - state.refused.at < TOKEN_MS;

/** The queue.idle event. As notify-discord it always ends well: a message that failed is one note in hooks.log. The state is only read. */
async function idle(e, ctx, to, file) {
  const note = (text) => ({ code: 0, out: { note: text } });
  const waits = (secs) => note(`discord: Discord asks to wait ${Math.ceil(secs)} s, so the message that the queue is idle was not sent.`);
  let state = EMPTY;
  try {
    state = readState(file);
  } catch {
    // It says nothing about a wait, so the message is tried.
  }
  const mark = markOf(ctx.token);
  if (isRefused(state, mark, ctx.now())) return note(LINES.token());
  if (state.mark === mark && ctx.now() < state.wait.send) return waits((state.wait.send - ctx.now()) / 1000);
  const nonce = unsent().nonce;
  for (let again = false; ; again = true) {
    try {
      await post(ctx, await openChannel(ctx, to), { text: idleText(e), nonce });
      return note('discord: message sent');
    } catch (err) {
      if (!(err instanceof Trouble)) throw err;
      if (err.kind !== 'wait') return note(lineOf(err));
      if (again || ctx.now() - ctx.began + err.after * 1000 >= RUN_MS) return waits(err.after);
      await ctx.sleep(err.after * 1000);
    }
  }
}

/**
 * One run of the plugin, for one batch or one queue.idle event.
 * @param {object} batch ravenseat.events.v1, or ravenseat.hook.v1 for queue.idle
 * @param {{ env?: object, dir?: string, send?: typeof fetch, now?: () => number, sleep?: (ms: number) => Promise<void>, rename?: typeof fs.promises.rename }} [o] dir: the plugin's folder
 * @returns {Promise<{ code: number, out?: object|null, err?: string }>} out: the answer; err: one of LINES
 */
export async function run(batch, { env = process.env, dir = env.RAVENSEAT_PLUGIN_DIR || path.dirname(fileURLToPath(import.meta.url)), send = fetch, now = Date.now, sleep = pause, rename = fs.promises.rename } = {}) {
  const bad = (kind) => ({ code: 1, err: LINES[kind]() });
  const token = /^[\w.-]{20,200}$/.exec(String(env[ENV_TOKEN] ?? '').trim())?.[0] ?? null;
  const to = /^\d{15,20}$/.exec(String(env[ENV_USER] ?? '').trim())?.[0] ?? null;
  const ctx = { token, send, now, sleep, began: now(), free: {}, worked: false, failed: [] };
  const file = path.resolve(dir, '..', '..', 'discord', 'state.json'); // dir is .ravenseat/hooks/discord
  if (batch?.schema === 'ravenseat.hook.v1' && batch.event === 'queue.idle') {
    if (!token || !to) return { code: 0, out: { note: LINES[token ? 'noUser' : 'noToken']() } };
    return idle(batch, ctx, to, file);
  }
  if (batch?.schema !== 'ravenseat.events.v1' || !Array.isArray(batch.events)) return bad('noBatch');
  const inbox = isMap(batch.inbox) ? batch.inbox : null;
  const looks = !batch.events.length;
  if (looks && !inbox) return bad('noPower');
  try {
    const state = readState(file);
    let saved = JSON.stringify(state);
    ctx.save = async (s) => {
      const text = JSON.stringify(s);
      if (text !== saved) await writeState(file, s, { rename, sleep });
      saved = text;
    };
    takeBatch(state, { events: batch.events, inbox, to });
    await ctx.save(state);
    if (!looks) return { code: 0 };
    if (!token) return bad('noToken');
    if (!to) return bad('noUser');
    /** Ends the look with a line. Ravenseat logs the first failure of a row only. When there is another line than the last one, this run
     *  ends well, so the next one gets its line. */
    const say = async (line, down = false) => {
      const other = !down && state.trouble !== null && state.trouble !== line;
      if (other) state.trouble = null;
      else {
        state.trouble ??= line;
        state.tell = state.tell.filter((l) => l !== line);
      }
      await ctx.save(state);
      return other ? { code: 0 } : { code: 1, err: line };
    };
    // The questions are for the paired user only, so another id gets none of them.
    if (inbox.paired && state.user && state.user !== to) return await say(LINES.other());
    // A limit is for the bot it was given to, so another token starts without one.
    const mark = markOf(token);
    if (state.mark !== mark) Object.assign(state, { mark, wait: { send: 0, read: 0 }, tell: state.tell.filter((l) => l !== state.limited?.line), limited: null });
    if (isRefused(state, mark, now())) return await say(LINES.token());
    state.refused = null;
    try {
      const out = await look(ctx, state, inbox);
      // In a wait that was logged, a look that called nothing is no sign that Discord is back.
      const waits = !ctx.worked && Math.max(state.wait.send, state.wait.read) > now() ? state.limited?.line : null;
      const line = state.tell[0] ?? waits;
      if (!out && line) return await say(line);
      state.trouble = null;
      await ctx.save(state);
      return { code: 0, out };
    } catch (e) {
      if (!(e instanceof Trouble)) throw e;
      return await say(lineOf(e), e.kind === 'down');
    }
  } catch {
    return bad('state');
  }
}

/** Reads the batch from stdin, runs, prints. Never throws, and prints no error of its own making. Returns the exit code. */
export async function main({ stdin = process.stdin.setEncoding('utf8'), print = (l) => process.stdout.write(`${l}\n`), warn = (l) => process.stderr.write(`${l}\n`), ...o } = {}) {
  let batch = null;
  try {
    let input = '';
    for await (const part of stdin) input += part;
    batch = JSON.parse(input);
  } catch {
    batch = null; // run says so
  }
  const r = await run(batch, o);
  if (r.out) print(JSON.stringify(r.out));
  if (r.err) warn(r.err);
  return r.code;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) process.exitCode = await main();
