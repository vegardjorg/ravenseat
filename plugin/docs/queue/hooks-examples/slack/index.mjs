// slack 1.1.0: each owner question as a Slack message of its own, answered with a reply in its thread, and short news from the queue.
// How to set it up: plugin/docs/queue/plugins.md, "Slack". Plain Node 18+, no imports from Ravenseat: edit it freely.
//
// THREE KINDS OF RUNS:
//   a batch with events   only puts what is to be shown in the state file. No network, so a question is never lost when Slack is
//                         down, and the plugin is not paused for it.
//   a batch without       a look: sends what waits, then reads the threads of the open questions and prints the replies as
//                         { inbox, cursor }. Ravenseat decides what they do: it knows the paired user, the codes and the ids used. What
//                         came of them is in the next batch, as `replies`.
//   queue.idle            one message with counts only. It reads the state file but never writes it, since a look may be running.
// It prints nothing but that, so it can answer as you within the list in plugins.md, and never push or run a command.
//
// WHO: only the user you paired. A batch never says who that is, so the plugin learns it from the first reply to a message.
// Before that it passes on only what looks like a pair code. A message an app wrote, also this one, is never read as an answer.
// WHAT IS READ: the threads of open questions, and the pairing message while nobody is paired. Nothing else in the channel.
// ONCE: a message's channel and time are its id, and Ravenseat uses an id once. How far each thread is read counts first when
// Ravenseat has saved the cursor printed with it (pending), so a reply it did not take is read again.
// THE LIMIT: Slack counts the reads of all threads together, about 50 a minute for an app in the workspace it was made in. A look reads
// at most READS_MAX pages, the thread that has waited longest first, a second apart: 28 a minute at most.
// ONE THREAD OR MESSAGE THAT FAILS never stops the others. It is tried again in its turn, and its line is logged once.
// If Slack took a message but its answer was lost, that message is sent once more: twice is better than never.
//
// THE STATE is in .ravenseat/slack/state.json: the paired user's Slack id and the texts shown and not yet shown. The folder ignores
// itself in git. It is not under .ravenseat/hooks: Ravenseat warns when a file there changes while a task runs.
//
// THE TOKEN comes from SLACK_BOT_TOKEN. It is sent only in a header to slack.com, and no redirect is followed. No error of a request is
// ever printed: only the texts in LINES are, with an error code or a scope from Slack when it has the shape of one.
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ENV_TOKEN = 'SLACK_BOT_TOKEN';
const ENV_CHANNEL = 'SLACK_CHANNEL';
/** Fixed: an address from the environment could send the token, and answers in your name, through another server. */
const API = 'https://slack.com';

const RUN_MS = 33_000; // no request starts later than this in a run, under the 45 s in ravenseat-plugin.json
const SEND_MS = 12_000; // of that, for sending what waits
const REQUEST_MS = 5_000;
const GAP_MS = 1_000; // Slack asks for at most one message a second in a channel, and one call a second of a method
const READS_MAX = 7; // calls for replies in one look: 4 looks a minute give 28
const DOWN_MAX = 2; // so many threads without an answer, and none with one: Slack is down
const AGAIN_MS = 60_000; // the first wait before a message that got no answer, or a question that was refused, is sent again; it doubles
const AGAIN_MAX_MS = 5 * 60_000; // each time, to this. Without an answer Slack may have taken it, so each try can be one more message
const NOTE_FAILS = 5; // and a note is given up after this many
const PAGE = 200;
const WAIT_UNKNOWN_SEC = 60; // a 429 that names no time; Slack counts in minutes
const WAITS_QUIET = 2; // so many in a row are normal; the next one is logged, once
const WAITS_APART_MS = 10 * 60_000; // longer than this between two of them, and it is a new row
const WAIT_LONG_SEC = 10 * 60; // one wait longer than this is logged at once
const WORKSPACE_FULL = 'message_limit_exceeded'; // it is about the workspace, so another app does not help
const MESSAGES_MAX = 50; // as many messages as Ravenseat takes in one answer
const ANSWER_BYTES = 60_000; // under the 64 KB of one answer
const REPLY_MAX = 2_000; // the longest text Ravenseat takes
const TEXT_MAX = 3_200; // with NOTE_MAX under 4,000: Slack may split a longer message
const NOTE_MAX = 600;
const CHOICES_MAX = 50;
const ITEMS_MAX = 300;
const NOTES_MAX = 100;
const ASKED_MAX = 200;
const NEWS_LINES = 5; // more news than this is one line with counts
const TOLD_MAX = 500; // more than two for each of the 200 events of a batch, which can come again
const TITLES_MAX = 200;

/** The background reader gives the plugin the environment it was itself started with. */
const RESTART = 'restart the background reader (see plugins.md).';

/** Everything that can be printed about a failure. hooks.log keeps 300 characters of a line. */
export const LINES = {
  down: () => 'slack: Slack does not answer. It is tried again by itself.',
  token: (why) => `slack: Slack refuses the bot token (${why}). Copy it again from your app, under OAuth & Permissions, set ${ENV_TOKEN}, then ${RESTART}`,
  scope: (scope) => `slack: the app lacks ${scope}. Add it under OAuth & Permissions and install the app again.`,
  channel: (why) => `slack: the bot is not in the channel, or ${ENV_CHANNEL} is wrong (${why}). In a private channel, type /invite and the bot's name. After a change of ${ENV_CHANNEL}, ${RESTART}`,
  refused: (why) => `slack: Slack refuses a request (${why}).`,
  update: (why) => `slack: Slack did not change a message (${why}). A question that is answered can still look open there.`,
  limit: (why) => `slack: Slack keeps telling this app to wait (${why}), so answers come late. Use an app made in this workspace, for this project only.`,
  long: (secs) => `slack: Slack asks this app to wait ${Math.ceil(secs / 60)} minutes, so messages and answers come late. Until then, answer on the board.`,
  full: (why) => `slack: the workspace sends too many messages (${why}). It is tried again by itself.`,
  noToken: () => `slack: ${ENV_TOKEN} is not set where the queue runs, or it is not a bot token (xoxb-). Set it, then ${RESTART}`,
  noChannel: () => `slack: ${ENV_CHANNEL} is not set where the queue runs, or it is not the ID of a user or a channel. Set it, then ${RESTART}`,
  noPower: () => 'slack: it does not have the power owner-answer, so it can take no answer. Give it with: ravenseat plugins enable slack --may owner-answer',
  noBatch: () => 'slack: the input is not a batch of events or a queue.idle event.',
  state: () => 'slack: its state file could not be read or saved.',
};
const lineOf = (e) => e.line ?? (LINES[e.kind] ?? LINES.refused)(e.why);
const HOW_CHOICE = 'Reply in this thread with a number, or with your own words.';
const HOW_ADVICE = 'Reply in this thread with your answer, or with ok to take the recommendation.';
const HOW_TEXT = 'Reply in this thread with your answer.';
const HELP = 'Each new question comes as a message of its own: reply in its thread. Those already open are on the board.';
const GREETING = 'Ravenseat: to pair, run "ravenseat plugins pair slack" in your own terminal, and reply in this thread with the code it shows.';
const ON_BOARD = 'Answer it on the board.';

const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => (isMap(o) && Object.hasOwn(o, k) ? o[k] : undefined);

// ---- Slack's text ---------------------------------------------------------------------------------------------------------

/** Text as Slack wants it. With < and > escaped no text can mention a person or a whole channel. */
export const esc = (v) => String(v ?? '').trim().replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Escaped text of at most max characters, with an ellipsis where it was cut, and never half a character or half an escape. */
export function cut(escaped, max) {
  if (escaped.length <= max) return escaped;
  return `${escaped.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '').replace(/&[a-z]*$/, '')}…`;
}

/** What a person wrote, from the text Slack gives: links, mentions and escapes as they were typed. */
export function plain(v) {
  return String(v ?? '')
    .replace(/<([^<>|]+)(?:\|([^<>]*))?>/g, (_all, to, label) => {
      if (/^[@#!]/.test(to)) return label ? `${to[0] === '#' ? '#' : '@'}${label.replace(/^[@#]/, '')}` : to.replace(/^!(subteam\^)?/, '@');
      return !label ? to : to.endsWith(label) ? label : `${label} (${to})`;
    })
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .trim();
}

// ---- The state file -------------------------------------------------------------------------------------------------------

/**
 * to: SLACK_CHANNEL as it was when the messages were sent. app: a short hash of the token the last batch had, never the token. me: the bot's own user id. user: the paired user's id, or null.
 * pairing: the message to reply to with a pair code, or null. items: code -> a question shown or to be shown: { id, text, how, choices, note,
 * closed, dirty, tries, at }; dirty: Slack has not got it as it is now; at: it is not sent before this time. An item that was sent, and pairing, is a thread: { channel, ts, oldest, readAt,
 * bad }; oldest: read up to here; bad: the line of the failure it has now, or null, also of a question Slack refuses to post. notes: messages to send: { text, about?, channel?, ts?,
 * tries?, at?, fails?, news? }, with channel and ts in that thread; fails: how many looks it failed in while Slack answered other calls; news: what one
 * note tells, see takeNews. told: the ids of the latest events that were read for news. titles: task id -> title. asked: message id -> { user, code, channel, ts } of a reply Ravenseat has not answered yet. pending: { cursor, marks } of the last answer, marks: the new `oldest`
 * of each thread. taken: the replies of the last batch, as text: after a look that failed they come again. notBefore: when a 429 ends.
 * trouble: the failure that was printed last. check: ask Slack again which bot this is, the token may be another one's. tell: lines to print once
 * each. unchanged: the line of the last chat.update when it was refused. limited: the row of 429s: { n, why, long, said }; long: the seconds of a long one, or null; said: it was logged.
 */
const EMPTY = {
  to: null, app: null, me: null, user: null, pairing: null, items: {}, notes: [], asked: {}, pending: null, taken: [], notBefore: 0, trouble: null,
  check: false, tell: [], unchanged: null, limited: null, told: [], titles: {},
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
  const word = (v) => (typeof v === 'string' ? v : null);
  const map = (v) => (isMap(v) ? v : null);
  const list = (v) => (Array.isArray(v) ? v : []);
  return {
    to: word(s?.to),
    app: word(s?.app),
    me: word(s?.me),
    user: word(s?.user),
    pairing: map(s?.pairing),
    items: map(s?.items) ?? {},
    notes: list(s?.notes),
    asked: map(s?.asked) ?? {},
    pending: isMap(s?.pending?.marks) ? s.pending : null,
    taken: list(s?.taken),
    notBefore: Number(s?.notBefore) || 0,
    trouble: word(s?.trouble),
    check: s?.check === true,
    tell: list(s?.tell).filter((l) => typeof l === 'string'),
    unchanged: word(s?.unchanged),
    limited: map(s?.limited),
    told: list(s?.told),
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

/** The message of a question, escaped, and the line that says how to answer. */
export function questionText(task, d) {
  const choices = Array.isArray(d.choices) ? d.choices.map(String) : [];
  const advice = typeof d.recommendation === 'string' ? d.recommendation.trim() : '';
  const best = choices.findIndex((c) => c.trim().toLowerCase() === advice.toLowerCase());
  let short = choices.length > CHOICES_MAX;
  const part = (v, max) => {
    const all = esc(v);
    short ||= all.length > max;
    return cut(all, max);
  };
  const each = Math.max(20, Math.floor(1_000 / Math.max(1, choices.length)));
  const blocks = [
    `Question ${part(d.question, 100)}${task ? ` (${part(task, 100)})` : ''}\n${part(d.text, 1_200)}`,
    choices.slice(0, CHOICES_MAX).map((c, i) => `${i + 1}. ${part(c, each)}${i === best ? ' (recommended)' : ''}`).join('\n'),
    advice && best < 0 ? `Recommended: ${part(advice, 300)}` : '',
  ].filter(Boolean);
  if (typeof d.context === 'string' && d.context.trim()) blocks.push(part(d.context, Math.max(20, TEXT_MAX - 200 - blocks.join('\n\n').length)));
  if (short) blocks.push('Some of this is cut. Read all of it on the board first.');
  return { text: cut(blocks.join('\n\n'), TEXT_MAX), how: choices.length ? HOW_CHOICE : advice ? HOW_ADVICE : HOW_TEXT, choices: choices.length };
}

/** Closes a message: its thread is not read any more and the note is added. by: 'event' is what the queue says, 'reply' what came of a reply. */
function close(item, note, by) {
  if (item.closed === 'event' || (item.closed && by === 'reply')) return;
  Object.assign(item, { note: cut(esc(note), NOTE_MAX), closed: by, dirty: true });
}

function takeEvent(state, e) {
  const d = isMap(e?.data) ? e.data : {};
  if (!d.question) return;
  const id = String(d.question);
  if (e.name === 'question.answered') {
    for (const x of Object.values(state.items)) if (x.id === id) close(x, d.answer ? `Answered: ${d.answer}` : 'Answered.', 'event');
    state.notes = state.notes.filter((n) => n.about !== id);
  } else if (e.name === 'question.opened') {
    // Kept until it is sent. The same code is the same message, also when the event comes twice.
    if (typeof d.code === 'string' && /^[A-Z0-9]{4,20}$/.test(d.code)) {
      if (!own(state.items, d.code)) state.items[d.code] = { id, ...questionText(e.task, d), note: null, closed: null, dirty: true, tries: 0, channel: null, ts: null, oldest: null, readAt: 0 };
    } else if (!state.notes.some((n) => n.about === id)) {
      // No code: it was changed before it was sent, so its text here is old.
      state.notes.push({ about: id, text: `Question ${cut(esc(id), 100)} cannot be answered from here. ${ON_BOARD}` });
    }
  }
}

// ---- News from the queue --------------------------------------------------------------------------------------------------
// The texts are the same in the plugins telegram, slack and discord. They share no code, so change all three.

/** One line of text for a task's id or title, escaped. */
const inLine = (v, max) => cut(esc(String(v ?? '').replace(/\s+/g, ' ')), max);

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
  if (!['task.created', 'task.status-changed', 'merge.red', 'merge.culprit', 'ci.finished'].includes(e?.name) || state.told.includes(e.id)) return;
  if (e.id) state.told.push(e.id);
  const d = isMap(e.data) ? e.data : {};
  const id = e.task ? String(e.task) : null;
  if (id && typeof d.title === 'string') {
    delete state.titles[id]; // it becomes the newest
    state.titles[id] = d.title.slice(0, 200);
  }
  const add = (kind) => setNews(state, [...newsOf(state).filter((n) => n.kind !== kind || n.id !== id), { kind, id, title: own(state.titles, id) ?? null }]);
  const drop = (gone) => setNews(state, newsOf(state).filter((n) => !gone(n)));
  if (e.name === 'ci.finished') {
    const commit = `ci ${d.sha}`;
    if (d.verdict === 'green') drop((n) => n.kind === 'ci');
    if (d.verdict !== 'check' || state.told.includes(commit)) return; // another failure than a check comes as a question
    if (d.sha) state.told.push(commit);
    add('ci');
  } else if (id && e.name === 'task.created') {
    if (d.status === 'proposed') add('proposed');
  } else if (id && e.name === 'task.status-changed') {
    drop((n) => n.id === id && (['ready', 'proposed'].includes(n.kind) || (n.kind === 'merge' && ['done', 'cancelled'].includes(d.to))));
    if (d.to === 'review') add('ready');
  } else if (id) add('merge');
}

/** What came of a reply. Only the paired user's replies get one, so its sender is the paired user. */
function takeReply(state, r) {
  const asked = own(state.asked, r?.messageId);
  delete state.asked[r?.messageId];
  if (!asked) return; // the state file was lost in between: there is no thread to say it in
  if (asked.user !== state.user) {
    if (state.user) Object.assign(state, { items: {}, notes: [] }); // another user is paired now, and the old codes are dead
    state.user = asked.user;
  }
  const text = cut(esc(r.text), NOTE_MAX);
  const item = asked.code ? own(state.items, asked.code) : null;
  if (item && ['done', 'answered', 'unknown-code'].includes(r.result)) close(item, r.result === 'unknown-code' ? `${r.text} If it is still open, answer it on the board.` : r.text, 'reply');
  if (text) state.notes.push({ text: r.result === 'paired' ? `${text}\n${HELP}` : text, channel: asked.channel, ts: asked.ts });
}

/** Another place or another bot: what is still open is sent again, and the old threads are left. */
function startAgain(state) {
  const open = Object.entries(state.items).filter(([, x]) => !x.closed);
  for (const [, x] of open) Object.assign(x, { channel: null, ts: null, bad: null, dirty: true, at: 0 });
  Object.assign(state, { pairing: null, pending: null, items: Object.fromEntries(open) });
}

/** Takes in what a batch says. The replies first: what the queue itself says about a question then has the last word. */
function takeBatch(state, { events, inbox, to, app }) {
  if (to && state.to !== to) {
    startAgain(state);
    Object.assign(state, { to, notBefore: 0, limited: null }); // the wait was for the other place
  }
  if (app && state.app !== app) {
    if (state.app) {
      Object.assign(state, { notBefore: 0, limited: null, check: true }); // the wait was for the other token, which may be another bot's
      for (const x of [...Object.values(state.items), ...state.notes]) if (x.at) x.at = 0;
    }
    state.app = app;
  }
  if (inbox) {
    if (state.pending && state.pending.cursor === inbox.cursor) for (const [key, ts] of Object.entries(state.pending.marks)) if (threadOf(state, key)) threadOf(state, key).oldest = ts;
    state.pending = null;
    if (!inbox.paired) Object.assign(state, { user: null, items: {}, notes: [] });
    const replies = Array.isArray(inbox.replies) ? inbox.replies : [];
    // A batch that failed comes again with the same replies. The whole reply is the key, and its messageId makes it unique.
    for (const r of replies) if (!state.taken.includes(JSON.stringify(r))) takeReply(state, r);
    state.taken = replies.map((r) => JSON.stringify(r));
    if (inbox.paired) state.pairing = null;
  }
  if (inbox?.paired || (!inbox && state.user)) for (const e of events) {
    takeEvent(state, e);
    takeNews(state, e);
  }
  // Decided before it was ever shown: there is nothing to show. Decided and shown so: it is done with.
  for (const [code, x] of Object.entries(state.items)) if (x.closed && (!x.ts || (x.closed === 'event' && !x.dirty))) delete state.items[code];
  trim(state);
}

// ---- Slack ---------------------------------------------------------------------------------------------------------------

/** A request that did not work. kind: a key of LINES, 'gone' (the message is not there), or 'wait' (429) with `after` in seconds. line: its line, when that was made before. It never holds the error itself. */
class Trouble extends Error {
  constructor(kind, { why = '', after = 0, line = null } = {}) {
    super(kind);
    Object.assign(this, { kind, why, after, line });
  }
}

/** The address of the service, the token and its hash for the state file, or null without a token. */
export function placeOf(env) {
  const token = String(env[ENV_TOKEN] ?? '').trim();
  if (!/^xoxb-[\w-]+$/.test(token)) return null;
  return { api: `${API}/api/`, token, app: createHash('sha256').update(token).digest('hex').slice(0, 16) };
}

const channelOf = (env) => /^[CGDUW][A-Z0-9]{2,40}$/.exec(String(env[ENV_CHANNEL] ?? '').trim())?.[0] ?? null;

/** What Slack's error codes mean here. One that is not named is 'refused', with its code in the line. */
const KINDS = {
  not_authed: 'token', invalid_auth: 'token', account_inactive: 'token', token_revoked: 'token', token_expired: 'token', not_allowed_token_type: 'token',
  missing_scope: 'scope',
  not_in_channel: 'channel', channel_not_found: 'channel', no_permission: 'channel', is_archived: 'channel',
  thread_not_found: 'gone', message_not_found: 'gone',
  ratelimited: 'wait', rate_limited: 'wait', message_limit_exceeded: 'wait',
  internal_error: 'down', fatal_error: 'down', service_unavailable: 'down', request_timeout: 'down',
};

/** The failures of one message or one thread that waiting does not end. They say nothing about the others. */
const FOR_GOOD = ['channel', 'refused'];

/** The scope a refused call needs: Slack's own word, else what the method takes. Which one a thread needs depends on the kind of channel. */
function scopeOf(needed, method) {
  if (typeof needed === 'string' && /^[a-z]+:[a-z.]+(,[a-z]+:[a-z.]+)*$/.test(needed) && needed.length < 100) return `the scope ${needed}`;
  return method === 'conversations.replies' ? 'a history scope for this kind of channel' : 'the scope chat:write';
}

/**
 * One request. Slack answers 200 also when it refuses, so only `ok: true` counts as done.
 * @param {{ place: object, send: typeof fetch, answered: boolean }} ctx answered: Slack answered a call in this run, also when it was a no to that call
 * @param {'json'|'query'} as conversations.replies does not read a JSON body, so its arguments go in the address
 */
async function call(ctx, method, args = {}, as = 'json') {
  let status;
  let answer;
  let header;
  try {
    const query = as === 'query';
    const r = await ctx.send(`${ctx.place.api}${method}${query ? `?${new URLSearchParams(args)}` : ''}`, {
      method: query ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${ctx.place.token}`, ...(query ? {} : { 'content-type': 'application/json; charset=utf-8' }) },
      ...(query ? {} : { body: JSON.stringify(args) }),
      redirect: 'error',
      signal: AbortSignal.timeout(REQUEST_MS),
    });
    status = r.status;
    header = r.headers?.get?.('retry-after');
    answer = await r.json().catch(() => null);
  } catch {
    throw new Trouble('down'); // the error itself is never kept: it could hold what was sent
  }
  if (status < 300 && answer?.ok === true) {
    ctx.answered = true;
    return answer;
  }
  const code = typeof answer?.error === 'string' && /^[a-z_]{1,60}$/.test(answer.error) ? answer.error : null;
  if (status === 429 || KINDS[code] === 'wait') {
    const after = Number(header);
    throw new Trouble('wait', { why: code ?? `HTTP ${status}`, after: header && Number.isFinite(after) && after >= 0 ? after : WAIT_UNKNOWN_SEC });
  }
  if (status >= 500) throw new Trouble('down');
  const kind = (code && KINDS[code]) || (code || status >= 400 ? 'refused' : 'down');
  if (kind === 'gone' || FOR_GOOD.includes(kind)) ctx.answered = true;
  throw new Trouble(kind, { why: kind === 'scope' ? scopeOf(answer.needed, method) : (code ?? `HTTP ${status}`) });
}

/** Posts one message, in the thread of `ts` when it is given. The text is escaped already, and no * or _ in it is formatting. Returns where it is. */
async function post(ctx, channel, text, ts = null) {
  const r = await call(ctx, 'chat.postMessage', { channel, text, ...(ts ? { thread_ts: ts } : {}), parse: 'none', mrkdwn: false, unfurl_links: false, unfurl_media: false });
  if (typeof r.ts !== 'string' || typeof r.channel !== 'string') throw new Trouble('down');
  return { channel: r.channel, ts: r.ts, oldest: r.ts, readAt: 0, bad: null };
}

/** A line to print once. While it waits it is not added again. */
const tell = (state, line) => void (state.tell.includes(line) || state.tell.push(line));

/** Sends or changes the message of a question. */
async function sendItem(ctx, state, item) {
  const text = `${item.text}\n\n${item.note ?? item.how}`;
  item.tries += 1; // one that fails goes behind the others
  if (!item.ts) {
    Object.assign(item, await post(ctx, state.to, text));
  } else {
    let line = null;
    await call(ctx, 'chat.update', { channel: item.channel, ts: item.ts, text, parse: 'none' }).catch((e) => {
      if (e.kind === 'gone') return; // you deleted the message
      if (!FOR_GOOD.includes(e.kind)) throw e;
      line = LINES.update(e.why); // it stays as it was, and the others go on
      state.check = true;
    });
    if (line && line !== state.unchanged) tell(state, line);
    state.unchanged = line;
    item.bad = null;
  }
  item.dirty = false;
}

/** When a message that failed is sent again: each try waits longer. */
const againAt = (ctx, tries) => ctx.now() + Math.min(AGAIN_MS * 2 ** (tries - 1), AGAIN_MAX_MS);

/**
 * Sends what waits, one message a second, for at most SEND_MS. Each is saved as sent at once. It ends at a question Slack refuses for
 * good: its line is logged once, and the question waits longer before each new try (refusedLine). One that got no answer is put in
 * ctx.failed, and the next is tried: after DOWN_MAX of them in a row the sending ends.
 */
async function sendWaiting(ctx, state, paired) {
  const due = (x) => !ctx.failed.includes(x) && !(x.at > ctx.now());
  let row = 0;
  /** No answer: is it this message or Slack? The end of the look knows. */
  const noAnswer = (x, e) => {
    if (e.kind !== 'down') return false;
    ctx.failed.push(x);
    row += 1;
    return true;
  };
  for (let first = true; row < DOWN_MAX; first = false) {
    const byTries = (a, b) => (a.tries ?? 0) - (b.tries ?? 0);
    const [note] = state.notes.filter(due).sort(byTries);
    const greet = !note && !paired && !state.pairing;
    const [item] = Object.values(state.items).filter((x) => x.dirty && due(x)).sort(byTries);
    if ((!note && !greet && !item) || ctx.now() - ctx.began >= SEND_MS) return;
    if (!first) await ctx.sleep(GAP_MS);
    if (note) {
      try {
        note.tries = (note.tries ?? 0) + 1;
        await post(ctx, note.channel ?? state.to, note.text, note.ts);
        row = 0;
      } catch (e) {
        if (noAnswer(note, e)) continue;
        if (!['refused', 'gone'].includes(e.kind) && !(note.ts && e.kind === 'channel')) throw e; // else it can never be sent
      }
      state.notes.splice(state.notes.indexOf(note), 1);
    } else if (greet) state.pairing = await post(ctx, state.to, GREETING);
    else {
      try {
        await sendItem(ctx, state, item);
        row = 0;
      } catch (e) {
        if (noAnswer(item, e)) continue;
        if (!FOR_GOOD.includes(e.kind)) throw e;
        const line = lineOf(e);
        if (!Object.values(state.items).some((x) => x.bad === line)) tell(state, line);
        Object.assign(item, { bad: line, at: againAt(ctx, item.tries) });
        return;
      }
    }
    await ctx.save(state);
  }
}

/**
 * The line of a question Slack refuses to post, also while it waits for its next try, or null: one that is not said yet, else the one said
 * last. Without it the looks between two tries would count as good, and each try as a new failure with its own row in the log.
 */
function refusedLine(state) {
  const lines = Object.values(state.items).filter((x) => x.dirty && !x.ts && x.bad && x.bad !== LINES.down()).map((x) => x.bad);
  return lines.find((l) => state.tell.includes(l)) ?? lines.find((l) => l === state.trouble) ?? lines[0] ?? null;
}

/**
 * The messages that got no answer in this look, when Slack answered another call: it is about them. Each waits longer before it is sent again,
 * a question's line is logged once, and a note is given up in the end.
 */
function blameMessages(ctx, state) {
  for (const x of ctx.failed) {
    x.at = againAt(ctx, x.tries);
    if (state.notes.includes(x)) {
      x.fails = (x.fails ?? 0) + 1;
      continue;
    }
    const line = LINES.down();
    if (state.trouble !== line && !Object.values(state.items).some((i) => i.bad === line)) tell(state, line);
    x.bad = line;
  }
  state.notes = state.notes.filter((n) => !(n.fails >= NOTE_FAILS));
}

// ---- What you write -------------------------------------------------------------------------------------------------------

/** The key of the pairing message among the threads. A code never has small letters. */
const PAIR = 'pair';
const threadOf = (state, key) => (key === PAIR ? state.pairing : own(state.items, key));

/** The threads a look reads, the one that has waited longest first: the open questions, or the pairing message while nobody is paired. */
export function threadsOf(state, paired) {
  const keys = paired ? Object.keys(state.items).filter((k) => state.items[k].ts && !state.items[k].closed) : state.pairing ? [PAIR] : [];
  return keys.sort((a, b) => threadOf(state, a).readAt - threadOf(state, b).readAt);
}

/** Is the message time a after b? They are texts of digits with a dot, and a number would lose the last ones. */
const isAfter = (a, b) => (a.length === b.length ? a > b : a.length > b.length);

/**
 * The new messages in a thread, oldest first, with the number of pages read, or null when no call was left for it. When the calls are used
 * up or one fails before its end, it is what was read so far, with the failure: Slack gives the earliest first, so the next look goes on
 * from there.
 */
async function readThread(ctx, thread) {
  const all = [];
  let failure = null;
  let pages = 0;
  let next = '';
  do {
    if (ctx.reads >= READS_MAX || ctx.now() - ctx.began >= RUN_MS) break;
    if (ctx.reads > 0) await ctx.sleep(GAP_MS);
    ctx.reads += 1;
    try {
      const r = await call(ctx, 'conversations.replies', { channel: thread.channel, ts: thread.ts, oldest: thread.oldest, limit: String(PAGE), ...(next ? { cursor: next } : {}) }, 'query');
      all.push(...(Array.isArray(r.messages) ? r.messages : []));
      next = typeof r.response_metadata?.next_cursor === 'string' ? r.response_metadata.next_cursor : '';
      pages += 1;
    } catch (e) {
      failure = e;
    }
  } while (next && !failure);
  if (!pages && !failure) return null;
  const messages = all.filter((m) => typeof m?.ts === 'string' && /^\d+\.\d+$/.test(m.ts) && isAfter(m.ts, thread.oldest)).sort((a, b) => (isAfter(a.ts, b.ts) ? 1 : -1));
  return { messages, pages, failure };
}

/** Does the text look like the code of `plugins pair` (8 characters)? Ravenseat checks if it is the one. */
const maybePairCode = (text) => /^[2-9A-HJKMNP-Z]{8}$/i.test(text.replace(/[\s-]+/g, ''));

/** What one message in a thread is: { message } for Ravenseat, { note } to say in the thread, or null when it is not from the paired user. */
export function readReply(m, key, state, paired) {
  const thread = threadOf(state, key);
  if (m.type !== 'message' || m.ts === thread.ts || m.thread_ts !== thread.ts) return null;
  // An app wrote it, also this one. Each sign is enough: Slack does not promise that all of them are there.
  if (typeof m.user !== 'string' || m.user === state.me || m.bot_id || m.bot_profile || m.subtype === 'bot_message') return null;
  const text = plain(m.text);
  const message = { messageId: `${thread.channel}:${m.ts}`, from: m.user };
  const known = state.user !== null;
  if (!paired || (known && m.user !== state.user)) return maybePairCode(text) ? { message: { ...message, text } } : null;
  // Paired, but the state was lost: Ravenseat compares the sender, and its reply says that this is the one.
  const no = (why) => (known ? { note: `${why} Nothing was changed.` } : null);
  // A file can come without the subtype.
  if (!text || (m.subtype && m.subtype !== 'thread_broadcast') || (Array.isArray(m.files) && m.files.length)) return no('Only plain text is read here.');
  if (text.length > REPLY_MAX) return no(`That is longer than ${REPLY_MAX} characters, the most that is read here.`);
  // Without choices, Ravenseat takes a 1 as yes to the recommendation, and it can be meant as an answer.
  if (thread.choices === 0 && /^1[.)]?$/.test(text)) return no(`This question has no numbered choices. Reply with ${thread.how === HOW_ADVICE ? 'ok to take the recommendation, or with ' : ''}a fuller answer.`);
  // As a choice, so that a number that is not in the list is refused and never becomes the answer.
  const number = thread.choices ? /^(\d{1,3})[.)]?$/.exec(text)?.[1] : null;
  return { message: { ...message, code: key, ...(number ? { choice: Number(number) } : { text }) } };
}

/** Reads the messages of one thread into the answer, as many as fit in it. The rest comes again: its mark is the last one read. */
function takeMessages(state, key, messages, got, paired) {
  const thread = threadOf(state, key);
  for (const m of messages) {
    const r = readReply(m, key, state, paired);
    if (r?.message) {
      const bytes = Buffer.byteLength(JSON.stringify(r.message)) + 1;
      if (got.inbox.length === MESSAGES_MAX || got.bytes + bytes > ANSWER_BYTES) return;
      got.bytes += bytes;
      got.inbox.push(r.message);
      state.asked[r.message.messageId] = { user: m.user, code: r.message.code ?? null, channel: thread.channel, ts: thread.ts };
    }
    if (r?.note && !state.notes.some((n) => n.text === r.note && n.ts === thread.ts)) state.notes.push({ text: r.note, channel: thread.channel, ts: thread.ts });
    got.marks[key] = m.ts;
  }
}

/** Asks Slack which bot this is. Another one than before cannot read or change the messages of the old one: they are sent again. */
async function checkBot(ctx, state) {
  const { user_id: me } = await call(ctx, 'auth.test');
  if (typeof me !== 'string') throw new Trouble('down');
  if (state.me && state.me !== me) startAgain(state);
  Object.assign(state, { me, check: false });
}

/**
 * Reads the threads, as many as the limit lets it. Fails when none of them can be read. Returns true when one was read.
 * A thread without an answer is one that fails when Slack answered about another in the same look. Else Slack is down, and the look
 * ends after DOWN_MAX of them; one that is known to fail does not count.
 */
async function readThreads(ctx, state, got, paired) {
  if (!threadsOf(state, paired).length) return false;
  if (!state.me || state.check) await checkBot(ctx, state);
  let failed = null;
  let answered = false;
  let anyRead = false;
  let fresh = 0;
  const down = [];
  /** The thread cannot be read: its line is logged once, also when more threads have it, or when the look before this one failed with it. */
  const markBad = (thread, line) => {
    if (state.trouble !== line && !threadsOf(state, paired).some((k) => threadOf(state, k).bad === line)) tell(state, line);
    thread.bad = line;
  };
  for (const key of threadsOf(state, paired)) {
    const thread = threadOf(state, key);
    const read = await readThread(ctx, thread);
    if (!read) break;
    const e = read.failure;
    // Also one that failed for good has had its turn. One that Slack had no time for has not.
    if (!e || read.pages || e.kind === 'down' || FOR_GOOD.includes(e.kind)) thread.readAt = ctx.now();
    takeMessages(state, key, read.messages, got, paired);
    answered ||= !e || read.pages > 0 || e.kind === 'gone' || FOR_GOOD.includes(e.kind);
    if (!e) {
      thread.bad = null;
      anyRead = true;
    } else if (e.kind === 'down') {
      failed = e;
      down.push(thread);
      if (thread.bad !== lineOf(e)) fresh += 1;
      if (!answered && fresh === DOWN_MAX) throw e;
    } else if (e.kind === 'gone') {
      // You deleted the message, so nobody can reply to it.
      if (key === PAIR) state.pairing = null;
      else {
        state.notes.push({ about: thread.id, text: `The message of question ${cut(esc(thread.id), 100)} is gone. ${ON_BOARD}` });
        delete state.items[key];
      }
    } else if (FOR_GOOD.includes(e.kind)) {
      failed = e;
      markBad(thread, lineOf(e));
      state.check = true;
    } else throw e;
  }
  if (down.length && !answered) throw failed;
  for (const thread of down) markBad(thread, LINES.down());
  if (failed && threadsOf(state, paired).every((k) => threadOf(state, k).bad)) throw failed;
  return anyRead;
}

// ---- One run ---------------------------------------------------------------------------------------------------------------

/** Slack asks to wait: until when, and how many times in a row it did. A call that worked in between does not end the row. */
function noteWait(state, e, now) {
  if (!state.limited || now > state.notBefore + WAITS_APART_MS) state.limited = { n: 0, why: e.why, long: null, said: false };
  state.limited.n += 1;
  if (e.after > WAIT_LONG_SEC && !state.limited.long) Object.assign(state.limited, { long: e.after, said: false });
  state.notBefore = now + e.after * 1000;
}

/** One look: what waits is sent, then the threads are read. Returns what is printed, or null. */
async function look(ctx, state, { paired, cursor }) {
  const got = { inbox: [], bytes: 0, marks: {} };
  let trouble = null;
  const failed = (e) => {
    if (!(e instanceof Trouble)) throw e;
    if (e.kind === 'wait') noteWait(state, e, ctx.now());
    if (e.kind === 'token') state.check = true; // the next token may be another bot's
    trouble ??= e;
  };
  // One that may not write may still read. In these cases the next call would fail too.
  const over = () => ['wait', 'down', 'token'].includes(trouble?.kind);
  // First: another bot can neither change nor read the messages that are there.
  if (state.check && (state.pairing || Object.values(state.items).some((x) => x.ts))) await checkBot(ctx, state).catch(failed);
  if (!over()) await sendWaiting(ctx, state, paired).catch(failed);
  const read = over() ? false : await readThreads(ctx, state, got, paired).catch(failed);
  if (ctx.failed.length && ctx.answered) blameMessages(ctx, state);
  else if (ctx.failed.length) trouble ??= new Trouble('down');
  // A refused question fails the look only when no thread was read, since after a failed look the next one comes later.
  const line = read ? null : refusedLine(state);
  if (line) trouble ??= new Trouble('refused', { line });
  trim(state);
  // What was read counts first. A failure is said by the next look, if it is still there.
  if (!Object.keys(got.marks).length) {
    if (trouble) throw trouble;
    return null;
  }
  const next = (Number.isSafeInteger(cursor) && cursor >= 0 ? cursor : 0) + 1;
  state.pending = { cursor: next, marks: got.marks };
  return { inbox: got.inbox, cursor: next };
}

/** The message when the queue is idle: counts only. */
export function idleText(e) {
  const n = Number(e?.counts?.waitingOnOwner);
  return `Ravenseat: the queue is idle, nothing active or startable.${Number.isInteger(n) && n > 0 ? ` ${n} question${n === 1 ? ' waits' : 's wait'} on you.` : ''}`;
}

/** The queue.idle event. As slack-queue-idle it always ends well: a message that failed is one note in hooks.log. */
async function idle(e, ctx, to, file) {
  const note = (text) => ({ code: 0, out: { note: text } });
  const late = (secs) => note(`slack: Slack asks to wait ${secs} s, so the message that the queue is idle was not sent.`);
  let state = EMPTY;
  try {
    state = readState(file);
  } catch {
    // It only says if a wait is running: without it the message is sent.
  }
  const waited = state.to === to && (!state.app || state.app === ctx.place.app); // the wait is for this place and this token
  if (waited && ctx.now() < state.notBefore) return late(Math.ceil((state.notBefore - ctx.now()) / 1000));
  for (let again = false; ; again = true) {
    try {
      await post(ctx, to, idleText(e));
      return note('slack: message sent');
    } catch (err) {
      if (!(err instanceof Trouble)) throw err;
      if (err.kind !== 'wait') return note(lineOf(err));
      if (again || ctx.now() - ctx.began + err.after * 1000 >= RUN_MS) return late(err.after);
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
  const place = placeOf(env);
  const to = channelOf(env);
  const ctx = { place, send, now, sleep, began: now(), reads: 0, answered: false, failed: [] };
  const file = path.resolve(dir, '..', '..', 'slack', 'state.json'); // dir is .ravenseat/hooks/slack
  if (batch?.schema === 'ravenseat.hook.v1' && batch.event === 'queue.idle') {
    if (!place || !to) return { code: 0, out: { note: LINES[place ? 'noChannel' : 'noToken']() } };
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
    takeBatch(state, { events: batch.events, inbox, to, app: place?.app });
    await ctx.save(state);
    if (!looks) return { code: 0 };
    if (!place) return bad('noToken');
    if (!to) return bad('noChannel');
    /** Ends the look with a line. Ravenseat logs the first failure of a row only. When Slack answers again, but with another refusal, this
     *  run says that it answers, so the next one gets its line. */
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
    /** Slack asked to wait. A row of them, or a long one, gets its line once: said again only until a look has worked, since that is one row in the log. */
    const waits = async () => {
      const { n, why, long, said } = state.limited ?? { n: 0 };
      const line = long ? LINES.long(long) : why === WORKSPACE_FULL ? LINES.full(why) : LINES.limit(why);
      if ((n <= WAITS_QUIET && !long) || (said && state.trouble !== line)) {
        await ctx.save(state);
        return { code: 0 };
      }
      state.limited.said = state.trouble === null || state.trouble === line;
      return say(line);
    };
    if (now() < state.notBefore) return await waits();
    try {
      const out = await look(ctx, state, inbox);
      if (!out && state.tell.length) return await say(state.tell[0]);
      state.trouble = null;
      await ctx.save(state);
      return { code: 0, out };
    } catch (e) {
      if (!(e instanceof Trouble)) throw e;
      return e.kind === 'wait' ? await waits() : await say(lineOf(e), e.kind === 'down');
    }
  } catch {
    return bad('state');
  }
}

/** Reads the batch from stdin, runs, prints. Never throws, and prints no error of its own making. */
async function main() {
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
