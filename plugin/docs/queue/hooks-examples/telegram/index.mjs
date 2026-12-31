// telegram 1.1.0: owner questions and proposed tasks in your own private Telegram chat, answered with a tap or a reply, and short news
// from the queue. How to set it up: plugin/docs/queue/plugins.md, "Telegram". Plain Node 18+, no imports from Ravenseat: edit it freely.
//
// FOUR KINDS OF RUNS. The background reader starts the first two, one at a time:
//   a batch with events   only puts what is to be shown in the state file. No network, so an event is never lost when
//                         Telegram is down, and the plugin is not paused for it.
//   a batch without       a look: sends what waits, then waits up to 20 s for a tap or a message (getUpdates) and prints it
//                         as { inbox, cursor }. Ravenseat decides what it does: it knows the paired user, the codes and the ids used.
//                         What came of it is in the next batch, as `replies`.
//   queue.idle            one message with counts only. It reads the state file but never writes it, since a look may be running.
//   the word check        `ravenseat telegram check`: asks Telegram which bot the token belongs to.
// It prints nothing but that, so it can answer as you within the list in plugins.md, and never push or run a command.
//
// WHO: only a private chat, and only the user you paired. A batch never says who that is, so the plugin learns it from the first
// reply to a message. Before that it passes on only what looks like a pair code.
// ONCE: an update's own id is the message id, and Ravenseat uses an id once. Its cursor is the update to read from next.
// If Telegram took a message but its answer was lost, that message is sent once more: twice is better than never.
//
// THE STATE is in .ravenseat/telegram/state.json: your chat id and the texts shown and not yet shown. The folder ignores itself in git.
// It is not under .ravenseat/hooks: Ravenseat warns when a file there changes while a task runs.
//
// THE TOKEN comes from TELEGRAM_BOT_TOKEN. It is part of every address, so no error of a request is ever printed: only the fixed
// texts in LINES are. It is sent to api.telegram.org only, and no redirect is followed.
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ENV_TOKEN = 'TELEGRAM_BOT_TOKEN';
/** Fixed: an address from the environment could send the token, and answers in your name, through another server. */
const API = 'https://api.telegram.org';

const WAIT_SEC = 20; // how long one look waits for a message
const RUN_MS = 38_000; // what one look may take, under the 45 s in ravenseat-plugin.json
const SEND_MS = 12_000; // of that, for sending what waits
const REQUEST_MS = 5_000;
const GAP_MS = 1_000; // Telegram asks for at most one message a second in a chat
const WAIT_UNKNOWN_SEC = 30; // a 429 that names no time
const WAIT_LONG_SEC = 10 * 60; // a wait longer than this is logged
const OLD_MS = 10 * 60_000; // the first look skips older messages; a pair code lasts as long
const UPDATES_MAX = 50; // as many messages as Ravenseat takes in one answer
const ANSWER_BYTES = 60_000; // under the 64 KB of one answer
const REPLY_MAX = 2_000; // the longest text Ravenseat takes
const TEXT_MAX = 3_400; // with NOTE_MAX under the 4,096 of a message
const NOTE_MAX = 600;
const BUTTONS_MAX = 50;
const ITEMS_MAX = 300;
const NOTES_MAX = 100;
const ASKED_MAX = 200;
const NEWS_LINES = 5; // more news than this is one line with counts
const TOLD_MAX = 500; // more than two for each of the 200 events of a batch, which can come again
const TITLES_MAX = 200;

const RESTART = 'restart the background reader (see plugins.md).';
/** Everything that can be printed about a failure. No text of an error, an address or an answer is ever added. */
export const LINES = {
  down: 'telegram: Telegram does not answer. It is tried again by itself.',
  token: `telegram: Telegram refuses the bot token: it is wrong or was withdrawn. Get a new one from BotFather, set ${ENV_TOKEN}, then ${RESTART}`,
  taken: "telegram: another program reads this bot's messages, or the bot has a webhook. Give this project a bot of its own.",
  blocked: 'telegram: the bot may not write to you. Open its chat in Telegram and start it again.',
  refused: 'telegram: Telegram refuses the request for messages.',
  long: `telegram: Telegram asks this bot to wait more than ${WAIT_LONG_SEC / 60} minutes, so messages and answers come late. Until then, answer on the board.`,
  noToken: `telegram: ${ENV_TOKEN} is not set where the queue runs, or it is not a bot token. Set it, then ${RESTART}`,
  noPower: 'telegram: it does not have the power owner-answer, so it can take no answer. Give it with: ravenseat plugins enable telegram --may owner-answer',
  noBatch: 'telegram: the input is not a batch of events or a queue.idle event.',
  state: 'telegram: its state file could not be read or saved.',
};
/** What `ravenseat telegram check` says when it cannot name the bot. The terminal has its own variables, and nothing is tried again. */
export const CHECK = {
  noToken: `telegram: ${ENV_TOKEN} is not set in this terminal, or it is not a bot token. Set it, open a new terminal and try again.`,
  token: LINES.token,
  down: 'telegram: Telegram does not answer. Check your network and try again.',
  other: 'telegram: Telegram answers, but does not say which bot this is. Try again later.',
};
const HELP = 'Tap a choice, or reply to a question with your own words. Commands: /status, /pause, /resume, /add <title> (a proposal, with the mission on the lines after it).';
const GREETING = 'To pair, run "ravenseat plugins pair telegram" in your own terminal and send me the code it shows.';
const ON_BOARD = 'Answer it on the board.';

const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => (isMap(o) && Object.hasOwn(o, k) ? o[k] : undefined);

/** At most max characters, with an ellipsis where it was cut, and never half a character. */
export function cut(v, max) {
  const s = String(v ?? '').trim();
  return s.length <= max ? s : `${s.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '')}…`;
}

// ---- The state file -------------------------------------------------------------------------------------------------------

/**
 * chat: the paired user's chat id, or null. items: code -> a question or task shown or to be shown: { kind, id, text, buttons, choices, note,
 * closed, messageId, dirty }; choices: how many a question has; dirty: Telegram has not got it as it is now. notes: plain messages to send: { text, chat?, about?, news? }.
 * news: what one note tells, see takeNews. told: the ids of the latest events that were read for news. titles: task id -> title.
 * asked: update id -> { chat, code, tap } of a message Ravenseat has not answered yet. taken: the replies of the last batch, as text:
 * after a look that failed they come again. notBefore: when a 429 ends. long: it is a long one. app: a short hash of the token the last
 * batch had, never the token. bot: the id of the bot it is for. trouble: the failure that was printed last, a key of LINES.
 */
const EMPTY = { chat: null, items: {}, notes: [], asked: {}, taken: [], notBefore: 0, long: false, app: null, bot: null, trouble: null, told: [], titles: {} };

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
    s = null; // a damaged file is started again: the next message from you says who you are
  }
  return {
    chat: typeof s?.chat === 'string' ? s.chat : null,
    items: isMap(s?.items) ? s.items : {},
    notes: Array.isArray(s?.notes) ? s.notes : [],
    asked: isMap(s?.asked) ? s.asked : {},
    taken: Array.isArray(s?.taken) ? s.taken : [],
    notBefore: Number(s?.notBefore) || 0,
    long: s?.long === true,
    app: typeof s?.app === 'string' ? s.app : null,
    bot: typeof s?.bot === 'string' ? s.bot : null,
    trouble: typeof s?.trouble === 'string' ? s.trouble : null,
    told: Array.isArray(s?.told) ? s.told : [],
    titles: isMap(s?.titles) ? s.titles : {},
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

/** The newest `max` entries of a map; `keep` says which are dropped last. */
const newest = (map, max, keep = () => false) => {
  const all = Object.entries(map);
  if (all.length <= max) return map;
  const drop = new Set([...all.filter(([, v]) => !keep(v)), ...all.filter(([, v]) => keep(v))].slice(0, all.length - max).map(([k]) => k));
  return Object.fromEntries(all.filter(([k]) => !drop.has(k)));
};

function trim(state) {
  state.items = newest(state.items, ITEMS_MAX, (x) => x.dirty || !x.closed);
  state.asked = newest(state.asked, ASKED_MAX);
  state.notes = state.notes.slice(-NOTES_MAX);
  state.told = state.told.slice(-TOLD_MAX);
  state.titles = newest(state.titles, TITLES_MAX);
}

// ---- What is shown --------------------------------------------------------------------------------------------------------

/** The message of a question, with its buttons. */
export function questionText(task, d) {
  const choices = Array.isArray(d.choices) ? d.choices.map(String) : [];
  const advice = typeof d.recommendation === 'string' ? d.recommendation.trim() : '';
  const best = choices.findIndex((c) => c.trim().toLowerCase() === advice.toLowerCase());
  let short = choices.length > BUTTONS_MAX;
  const part = (v, max) => {
    const s = cut(v, max);
    short ||= s !== String(v ?? '').trim();
    return s;
  };
  const each = Math.max(20, Math.floor(1_000 / Math.max(1, choices.length)));
  const mark = (i) => (i === best ? ' (recommended)' : '');
  const blocks = [
    `Question ${part(d.question, 100)}${task ? ` (${part(task, 100)})` : ''}\n${part(d.text, 1_200)}`,
    choices.slice(0, BUTTONS_MAX).map((c, i) => `${i + 1}. ${part(c, each)}${mark(i)}`).join('\n'),
    advice && best < 0 ? `Recommended: ${part(advice, 300)}` : '',
  ].filter(Boolean);
  if (typeof d.context === 'string' && d.context.trim()) blocks.push(part(d.context, Math.max(20, TEXT_MAX - 200 - blocks.join('\n\n').length)));
  if (short) blocks.push('Some of this is cut. Read all of it on the board first.');
  let buttons = choices.slice(0, BUTTONS_MAX).map((c, i) => `${i + 1}. ${cut(c, 40)}${mark(i)}`);
  // Ravenseat reads "1" on a question without choices as a yes to its recommendation.
  if (!choices.length && advice) buttons = ['As recommended'];
  return { text: cut(blocks.join('\n\n'), TEXT_MAX), buttons, choices: choices.length };
}

const taskText = (id, d) => ({
  text: `Proposed task ${cut(id, 100)}${d.class ? ` (class ${cut(d.class, 10)})` : ''}\n${cut(d.title, 1_000)}\n\nIf the title does not say enough, read its mission on the board first.`,
  buttons: ['Approve'],
});

/** Closes a message: its buttons go and the note is added. by: 'event' is what the queue says, 'reply' what came of a tap. */
function close(item, note, by) {
  if (item.closed === 'event' || (item.closed && by === 'reply')) return;
  Object.assign(item, { note: cut(note, NOTE_MAX), closed: by, dirty: true });
}

const closeAll = (state, kind, id, note) => {
  for (const x of Object.values(state.items)) if (x.kind === kind && x.id === id) close(x, note, 'event');
  state.notes = state.notes.filter((n) => n.about !== `${kind}:${id}`);
};

/** An open question or a proposed task: kept until it is sent. The same code is the same message, also when the event comes twice. */
function show(state, kind, id, code, what) {
  const about = `${kind}:${id}`;
  if (typeof code === 'string' && /^[A-Z0-9]{4,20}$/.test(code)) {
    if (!own(state.items, code)) state.items[code] = { kind, id, ...what, note: null, closed: null, messageId: null, dirty: true };
  } else if (!state.notes.some((n) => n.about === about)) {
    // No code: it was changed before it was sent, so its text here is old.
    state.notes.push({ about, text: `${kind === 'question' ? 'Question' : 'Proposed task'} ${cut(id, 100)} cannot be answered from here. ${ON_BOARD}` });
  }
}

function takeEvent(state, e) {
  const d = isMap(e?.data) ? e.data : {};
  if (e?.name === 'question.opened' && d.question) show(state, 'question', String(d.question), d.code, questionText(e.task, d));
  else if (e?.name === 'question.answered' && d.question) closeAll(state, 'question', String(d.question), d.answer ? `Answered: ${d.answer}` : 'Answered.');
  else if (e?.name === 'task.created' && d.status === 'proposed' && e.task) show(state, 'task', String(e.task), d.code, taskText(e.task, d));
  else if (e?.name === 'task.status-changed' && d.from === 'proposed') closeAll(state, 'task', String(e.task), d.to === 'cancelled' ? 'Declined.' : `Approved. It is ${d.to} now.`);
}

// ---- News from the queue --------------------------------------------------------------------------------------------------
// The texts are the same in the plugins telegram, slack and discord. They share no code, so change all three.

/** One line of text for a task's id or title. */
const inLine = (v, max) => cut(String(v ?? '').replace(/\s+/g, ' '), max);

/** The message with the news: a line for each, or one line with counts when there are many. */
export function newsText(news) {
  if (news.length > NEWS_LINES) {
    const some = (kind, one, many) => {
      const n = news.filter((x) => x.kind === kind).length;
      return n ? `${n} ${n === 1 ? one : many}` : '';
    };
    const counts = [some('ready', 'task is ready for review', 'tasks are ready for review'), some('merge', 'merge is red', 'merges are red'), some('ci', 'CI run is red', 'CI runs are red')];
    return `News from the queue: ${counts.filter(Boolean).join(', ')}. See the board.`;
  }
  const line = ({ kind, id, title }) => {
    if (kind === 'ci') return id ? `CI is red. The task that fixes it: ${inLine(id, 60)}` : 'CI is red.';
    return `${kind === 'ready' ? 'Ready for review' : 'Merge is red'}: ${inLine(id, 60)}${title ? ` ${inLine(title, 80)}` : ''}`;
  };
  return news.map(line).join('\n');
}

const newsOf = (state) => state.notes.find((n) => n.news)?.news ?? [];

/** What is not sent yet is one note, so it is one message also after a long time without an answer. */
function setNews(state, news) {
  const note = state.notes.find((n) => n.news);
  if (!news.length) state.notes = state.notes.filter((n) => n !== note);
  else if (note) Object.assign(note, { news, text: newsText(news) });
  else state.notes.push({ news, text: newsText(news) });
}

/**
 * Reads an event for news. News that is no longer true before it was sent goes. An event is read once: after a stop the reader can give
 * the same ones again. A second watch of a commit is another event about the same red CI, so its commit counts too.
 */
function takeNews(state, e) {
  if (!['task.status-changed', 'merge.red', 'merge.culprit', 'ci.finished'].includes(e?.name) || state.told.includes(e.id)) return;
  if (e.id) state.told.push(e.id);
  const d = isMap(e.data) ? e.data : {};
  const id = e.task ? String(e.task) : null;
  const add = (kind) => setNews(state, [...newsOf(state).filter((n) => n.kind !== kind || n.id !== id), { kind, id, title: own(state.titles, id) ?? null }]);
  const drop = (gone) => setNews(state, newsOf(state).filter((n) => !gone(n)));
  if (e.name === 'ci.finished') {
    const commit = `ci ${d.sha}`;
    if (d.verdict === 'green') drop((n) => n.kind === 'ci');
    if (d.verdict !== 'check' || state.told.includes(commit)) return; // another failure than a check comes as a question
    if (d.sha) state.told.push(commit);
    add('ci');
  } else if (id && e.name === 'task.status-changed') {
    if (typeof d.title === 'string') {
      delete state.titles[id]; // it becomes the newest
      state.titles[id] = cut(d.title, 200);
    }
    drop((n) => n.id === id && (n.kind === 'ready' || (n.kind === 'merge' && ['done', 'cancelled'].includes(d.to))));
    if (d.to === 'review') add('ready');
  } else if (id) add('merge');
}

/** What came of a message. Only the paired user's messages get a reply, so its sender is the paired user. */
function takeReply(state, r) {
  const asked = own(state.asked, r?.messageId);
  delete state.asked[r?.messageId];
  if (asked && asked.chat !== state.chat) {
    if (state.chat) Object.assign(state, { items: {}, notes: [] }); // another user is paired now, and the old codes are dead
    state.chat = asked.chat;
  }
  const text = cut(r?.text, NOTE_MAX);
  const item = asked?.code ? own(state.items, asked.code) : null;
  if (item && ['done', 'answered', 'unknown-code'].includes(r.result)) {
    close(item, r.result === 'unknown-code' ? `${text} If it is still open, answer it on the board.` : text, 'reply');
    if (asked.tap) return; // the message that was tapped says it
  }
  const more = r?.result === 'paired' ? `\n${HELP}` : r?.result === 'refused' && !asked?.code ? `\n${HELP}` : '';
  if (text) state.notes.push({ text: `${text}${more}` });
}

/** Takes in what a batch says. The replies first: what the queue itself says about a question then has the last word. */
function takeBatch(state, { events, inbox, app, bot }) {
  const changed = app && state.app && state.app !== app;
  // The wait was for the other bot, or for the chat that is unpaired now.
  if (changed || (inbox && !inbox.paired && state.chat !== null)) Object.assign(state, { notBefore: 0, long: false });
  // Another bot counts its messages itself: an old id could be another message there. What is open is sent again; a closed
  // one goes below. A new token of the same bot changes nothing.
  if (changed && state.bot !== bot) for (const x of Object.values(state.items)) Object.assign(x, { messageId: null, dirty: true });
  if (app) Object.assign(state, { app, bot });
  if (inbox && !inbox.paired) Object.assign(state, { chat: null, items: {}, notes: state.notes.filter((n) => n.chat) });
  if (inbox) {
    const replies = Array.isArray(inbox.replies) ? inbox.replies : [];
    // A batch that failed comes again with the same replies. The whole reply is the key, and its messageId makes it unique.
    for (const r of replies) if (!state.taken.includes(JSON.stringify(r))) takeReply(state, r);
    state.taken = replies.map((r) => JSON.stringify(r));
  }
  if (inbox?.paired || (!inbox && state.chat)) for (const e of events) {
    takeEvent(state, e);
    takeNews(state, e);
  }
  // Decided before it was ever shown: there is nothing to show.
  for (const [code, x] of Object.entries(state.items)) if (x.closed && !x.messageId) delete state.items[code];
  trim(state);
}

// ---- Telegram ------------------------------------------------------------------------------------------------------------

/** A request that did not work. kind: a key of LINES, or 'wait' (429) with `after` in seconds. It never holds the error itself. */
class Trouble extends Error {
  constructor(kind, after = 0) {
    super(kind);
    Object.assign(this, { kind, after });
  }
}

/** The address of the service with the token in it, or null without a token. */
export function placeOf(env) {
  const token = String(env[ENV_TOKEN] ?? '').trim();
  return /^\d+:[\w-]+$/.test(token) ? `${API}/bot${token}/` : null;
}

/** A short hash of an address with its token, for the state file. */
const appOf = (place) => place && createHash('sha256').update(place).digest('hex').slice(0, 16);

/** The id of the bot: what is before the colon in its token. Not a secret. */
const botOf = (place) => /\/bot(\d+):/.exec(place ?? '')?.[1] ?? null;

const KINDS = { 401: 'token', 403: 'blocked', 404: 'token', 409: 'taken', 429: 'wait' };

async function call(ctx, method, body, timeoutMs = REQUEST_MS) {
  let status;
  let answer;
  let header;
  try {
    const r = await ctx.send(`${ctx.place}${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    status = r.status;
    header = r.headers?.get?.('retry-after');
    answer = await r.json().catch(() => null);
  } catch {
    throw new Trouble('down'); // the error can hold the address, and the token is in it
  }
  if (status < 300 && answer?.ok === true) return answer.result;
  const code = status >= 400 ? status : Number(answer?.error_code);
  const after = [answer?.parameters?.retry_after, header].map(Number).find((n) => Number.isFinite(n) && n > 0);
  throw new Trouble(KINDS[code] ?? (code >= 400 && code < 500 ? 'refused' : 'down'), after ?? WAIT_UNKNOWN_SEC);
}

const keyboard = (code, item) => ({ inline_keyboard: item.closed ? [] : item.buttons.map((text, i) => [{ text, callback_data: `${code}:${i + 1}` }]) });

/** Sends or changes the message of an item. */
async function sendItem(ctx, state, code, item) {
  const body = { chat_id: state.chat, text: item.note ? `${item.text}\n\n${item.note}` : item.text, reply_markup: keyboard(code, item) };
  try {
    if (item.messageId) await call(ctx, 'editMessageText', { ...body, message_id: item.messageId });
    else item.messageId = (await call(ctx, 'sendMessage', body))?.message_id ?? null;
  } catch (e) {
    // Refused for good. An edit: you deleted the message, or it has that text already. A new one: say so in plain words.
    if (e.kind !== 'refused') throw e;
    if (!item.messageId) {
      state.notes.push({ about: `${item.kind}:${item.id}`, text: `${cut(item.id, 100)} could not be shown here. ${ON_BOARD}` });
      delete state.items[code];
    }
  }
  item.dirty = false;
}

/** Sends what waits, one message a second, for at most SEND_MS. Each is saved as sent at once. True: all of it was sent. */
async function sendWaiting(ctx, state) {
  for (let first = true; ; first = false) {
    const note = state.notes.find((n) => n.chat || state.chat);
    const [code, item] = (state.chat && Object.entries(state.items).find(([, x]) => x.dirty)) || [];
    if (!note && !item) return true;
    if (ctx.now() - ctx.began >= SEND_MS) return false;
    if (!first) await ctx.sleep(GAP_MS);
    if (note) {
      await call(ctx, 'sendMessage', { chat_id: note.chat ?? state.chat, text: note.text }).catch((e) => {
        if (e.kind !== 'refused' && !(note.chat && e.kind === 'blocked')) throw e; // else it can never be sent
      });
      state.notes.splice(state.notes.indexOf(note), 1);
    } else await sendItem(ctx, state, code, item);
    await ctx.save(state);
  }
}

// ---- What you send --------------------------------------------------------------------------------------------------------

/** Does the text look like the code of `plugins pair` (8 characters, also after /start)? Ravenseat checks if it is the one. */
const maybePairCode = (text) => /^[2-9A-HJKMNP-Z]{8}$/i.test(text.replace(/^\/start\s+/i, '').replace(/[\s-]+/g, ''));

/**
 * What one update is: { message } for Ravenseat, with tap (the id to answer) and code; { note } to send back, with chat; or null, when
 * it is not from the paired user in a private chat.
 */
export function readUpdate(u, state, { paired, first, now }) {
  const tap = u.callback_query;
  const m = tap ? tap.message : u.message;
  const from = (tap ?? m)?.from?.id;
  if (m?.chat?.type !== 'private' || !Number.isSafeInteger(from)) return null;
  const chat = String(m.chat.id);
  const message = { messageId: u.update_id, from };
  const known = state.chat !== null;
  const owner = known && String(from) === state.chat;
  if (tap) {
    const [, code, n] = /^([A-Z0-9]{4,20}):(\d{1,3})$/.exec(tap.data ?? '') ?? [];
    if (!code || !paired || first || (known && !owner)) return null;
    return { message: { ...message, code, choice: Number(n) }, chat, code, tap: tap.id };
  }
  if (first && !(Number(m.date) * 1000 >= now - OLD_MS)) return null;
  const text = typeof m.text === 'string' ? m.text.trim() : '';
  if (!paired || (known && !owner)) {
    if (maybePairCode(text)) return { message: { ...message, text }, chat };
    return !paired && /^\/(start|help)\b/i.test(text) ? { note: GREETING, chat } : null;
  }
  // Paired, but the state is gone: Ravenseat compares the sender, and its reply says that this is the one.
  if (!owner) return text && text.length <= REPLY_MAX ? { message: { ...message, text }, chat } : null;
  if (!text) return { note: `Only text and taps are read here. Nothing was changed.\n${HELP}` };
  if (text.length > REPLY_MAX) return { note: `That is longer than ${REPLY_MAX} characters, the most that is read here. Nothing was changed.` };
  if (/^\/(start|help)$/i.test(text)) return { note: HELP };
  const to = m.reply_to_message?.message_id;
  if (to === undefined || /^\/(status|pause|resume|add)\b/i.test(text)) return { message: { ...message, text }, chat };
  // A reply that finds no question is not read as a command: "pause" may have been an answer.
  const code = Object.keys(state.items).find((k) => state.items[k].messageId === to);
  if (!code) return { note: 'That message is not a question I know. Reply to the message of the question itself, or answer it on the board. Nothing was changed.' };
  const { choices } = state.items[code]; // a task has none
  // Without choices, Ravenseat takes a 1 as yes to the recommendation, and it can be meant as an answer.
  if (choices === 0 && /^1[.)]?$/.test(text)) return { note: 'This question has no numbered choices. Reply with a fuller answer, or tap the button when there is one. Nothing was changed.' };
  // As a choice, so that a number that is not in the list is refused and never becomes the answer.
  const number = choices ? /^(\d{1,3})[.)]?$/.exec(text)?.[1] : null;
  return { message: { ...message, code, ...(number ? { choice: Number(number) } : { text }) }, chat, code };
}

/** Reads the updates into the answer, as many as fit in it. The rest comes again: the cursor stops at the last one read. */
function takeUpdates(state, updates, o) {
  const inbox = [];
  const taps = [];
  let cursor;
  let bytes = 0;
  for (const u of updates) {
    if (!Number.isSafeInteger(u?.update_id)) continue;
    const got = readUpdate(u, state, o);
    bytes += got?.message ? Buffer.byteLength(JSON.stringify(got.message)) + 1 : 0;
    if (inbox.length === UPDATES_MAX || bytes > ANSWER_BYTES) break;
    cursor = u.update_id + 1;
    if (got?.message) {
      inbox.push(got.message);
      state.asked[u.update_id] = { chat: got.chat, code: got.code ?? null, tap: Boolean(got.tap) };
    }
    if (got?.tap) taps.push(got.tap);
    if (got?.note && !state.notes.some((n) => n.text === got.note && n.chat === got.chat)) state.notes.push({ text: got.note, ...(got.chat ? { chat: got.chat } : {}) });
  }
  trim(state);
  return { inbox, taps, cursor };
}

// ---- One run ---------------------------------------------------------------------------------------------------------------

/** One look: what waits is sent, then the new messages are read. Returns what is printed, or null. */
async function look(ctx, state, { paired, cursor }) {
  let blocked = false;
  const all = await sendWaiting(ctx, state).catch((e) => {
    if (e.kind !== 'blocked') throw e;
    blocked = true; // messages are still read: another user may be sending a pair code
    return false;
  });
  const left = Math.floor((RUN_MS - (ctx.now() - ctx.began) - REQUEST_MS) / 1000);
  const wait = all ? Math.max(0, Math.min(WAIT_SEC, left)) : 0;
  const from = Number.isSafeInteger(cursor) ? { offset: cursor } : {};
  const updates = await call(ctx, 'getUpdates', { ...from, limit: UPDATES_MAX, timeout: wait, allowed_updates: ['message', 'callback_query'] }, wait * 1000 + REQUEST_MS);
  const got = takeUpdates(state, Array.isArray(updates) ? updates : [], { paired, first: !Number.isSafeInteger(cursor), now: ctx.now() });
  if (blocked && got.cursor === undefined) throw new Trouble('blocked');
  // The button stops waiting. If this fails, the tap still counts.
  await Promise.all(got.taps.map((id) => call(ctx, 'answerCallbackQuery', { callback_query_id: id, text: 'Sent to the queue.' }, 3_000).catch(() => null)));
  return got.cursor === undefined ? null : { inbox: got.inbox, cursor: got.cursor };
}

/** The message when the queue is idle: counts only. */
export function idleText(e) {
  const n = Number(e?.counts?.waitingOnOwner);
  return `Ravenseat: the queue is idle, nothing active or startable.${Number.isInteger(n) && n > 0 ? ` ${n} question${n === 1 ? ' waits' : 's wait'} on you.` : ''}`;
}

/** The queue.idle event. It always ends well: a message that failed is one note in hooks.log. */
async function idle(e, ctx, file) {
  const note = (text) => ({ code: 0, out: { note: text } });
  const late = (secs) => note(`telegram: Telegram asks to wait ${secs} s, so the message that the queue is idle was not sent.`);
  let state = EMPTY;
  try {
    state = readState(file);
  } catch {
    // Without it nobody is known to write to, and the next line says so.
  }
  if (!state.chat) return note('telegram: it does not know your chat yet, so the message that the queue is idle was not sent. Pair first: ravenseat plugins pair telegram');
  if (state.app === appOf(ctx.place) && ctx.now() < state.notBefore) return late(Math.ceil((state.notBefore - ctx.now()) / 1000));
  for (let again = false; ; again = true) {
    try {
      await call(ctx, 'sendMessage', { chat_id: state.chat, text: idleText(e) });
      return note('telegram: message sent');
    } catch (err) {
      if (!(err instanceof Trouble)) throw err;
      if (err.kind !== 'wait') return note(LINES[err.kind]);
      if (again || ctx.now() - ctx.began + err.after * 1000 >= RUN_MS) return late(err.after);
      await ctx.sleep(err.after * 1000);
    }
  }
}

/**
 * `ravenseat telegram check`: one question to Telegram, which changes nothing there or here.
 * @param {{ env?: object, send?: typeof fetch }} [o]
 * @returns {Promise<{ code: number, line: string }>}
 */
export async function check({ env = process.env, send = fetch } = {}) {
  const place = placeOf(env);
  if (!place) return { code: 1, line: CHECK.noToken };
  try {
    const me = await call({ place, send }, 'getMe', {});
    if (!/^\w{1,64}$/.test(me?.username ?? '')) return { code: 1, line: CHECK.other };
    const name = inLine(String(me.first_name ?? '').replace(/\p{C}/gu, ' '), 64);
    return { code: 0, line: `telegram: the token in this terminal belongs to the bot @${me.username}${name ? ` (${name})` : ''}.` };
  } catch (e) {
    if (e.kind === 'wait') return { code: 1, line: `telegram: Telegram asks this bot to wait ${e.after} s. Try again after that.` };
    return { code: 1, line: CHECK[e.kind] ?? CHECK.other };
  }
}

/**
 * One run of the plugin, for one batch or one queue.idle event.
 * @param {object} batch ravenseat.events.v1, or ravenseat.hook.v1 for queue.idle
 * @param {{ env?: object, dir?: string, send?: typeof fetch, now?: () => number, sleep?: (ms: number) => Promise<void>, rename?: typeof fs.promises.rename }} [o] dir: the plugin's folder
 * @returns {Promise<{ code: number, out?: object|null, err?: string }>} out: the answer; err: one of LINES
 */
export async function run(batch, { env = process.env, dir = env.RAVENSEAT_PLUGIN_DIR || path.dirname(fileURLToPath(import.meta.url)), send = fetch, now = Date.now, sleep = pause, rename = fs.promises.rename } = {}) {
  const bad = (kind) => ({ code: 1, err: LINES[kind] });
  const file = path.resolve(dir, '..', '..', 'telegram', 'state.json'); // dir is .ravenseat/hooks/telegram
  if (batch?.schema === 'ravenseat.hook.v1' && batch.event === 'queue.idle') {
    const place = placeOf(env);
    return place ? idle(batch, { place, send, now, sleep, began: now() }, file) : { code: 0, out: { note: LINES.noToken } };
  }
  if (batch?.schema !== 'ravenseat.events.v1' || !Array.isArray(batch.events)) return bad('noBatch');
  const inbox = isMap(batch.inbox) ? batch.inbox : null;
  const looks = !batch.events.length;
  if (looks && !inbox) return bad('noPower');
  try {
    const state = readState(file);
    let saved = JSON.stringify(state);
    const save = async (s) => {
      const text = JSON.stringify(s);
      if (text !== saved) await writeState(file, s, { rename, sleep });
      saved = text;
    };
    const place = placeOf(env);
    takeBatch(state, { events: batch.events, inbox, app: appOf(place), bot: botOf(place) });
    await save(state);
    if (!looks) return { code: 0 };
    if (!place) return bad('noToken');
    /** Ends the look with a line. Ravenseat logs the first failure of a row only. When Telegram answers again, but with another refusal,
     *  this run says that it answers, so the next one gets its line. */
    const say = async (kind) => {
      const other = kind !== 'down' && state.trouble !== null && state.trouble !== kind;
      if (other) state.trouble = null;
      else state.trouble ??= kind;
      await save(state);
      return other ? { code: 0 } : bad(kind);
    };
    /** Telegram asked to wait. A long one gets its line: said at each look, since that is one row in the log. */
    const waits = async () => {
      if (state.long) return say('long');
      await save(state);
      return { code: 0 };
    };
    if (now() < state.notBefore) return await waits();
    const ctx = { place, send, now, sleep, save, began: now() };
    try {
      const out = await look(ctx, state, inbox);
      Object.assign(state, { long: false, trouble: null });
      await save(state);
      return { code: 0, out };
    } catch (e) {
      if (!(e instanceof Trouble)) throw e;
      if (e.kind !== 'wait') return await say(e.kind);
      Object.assign(state, { notBefore: now() + e.after * 1000, long: e.after > WAIT_LONG_SEC });
      return await waits();
    }
  } catch {
    return bad('state');
  }
}

/** Reads the batch from stdin, runs, prints. Never throws, and prints no error of its own making. */
async function main() {
  if (process.argv[2] === 'check') {
    const { code, line } = await check();
    process.stdout.write(`${line}\n`);
    process.exitCode = code;
    return;
  }
  let batch = null;
  try {
    let input = '';
    for await (const part of process.stdin.setEncoding('utf8')) input += part;
    batch = JSON.parse(input);
  } catch {
    batch = null; // run says so
  }
  const r = await run(batch);
  if (r.out) process.stdout.write(`${JSON.stringify(r.out)}\n`);
  if (r.err) process.stderr.write(`${r.err}\n`);
  process.exitCode = r.code;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main();
