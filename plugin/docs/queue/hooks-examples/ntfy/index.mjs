// ntfy 1.1.0: a phone ping through ntfy (https://ntfy.sh) when owner questions wait, and when the queue is idle.
// How to set it up: plugin/docs/queue/plugins.md, "ntfy". Plain Node 18+, no imports from Ravenseat: edit it freely.
//
// ONE WAY: an ntfy message does not say who sent it, so nothing is ever read from the topic. You answer on the board.
//
// WHAT IS SENT: counts only, no text, task id, title, file name or path. With NTFY_QUESTION_TEXT=on, each new question as a ping of its own
// instead: its text, its choices and the recommendation. Off unless you turn it on, since anyone who knows the name of a public topic can
// read it, and the server keeps it for hours.
//
// TWO EVENTS TELL OF THE SAME QUESTION. The background reader brings question.opened, soon after each question. Once it does (textOn or counts
// in the state file) to the same topic, owner.needed, at most once an hour, sends its count only when the reader's own tries failed. Else it
// sends the count and writes the time in count.json, and the reader leaves out what was open then. The reader has the variables it was
// started with, so its topic can be missing or another one.
//
// WHAT WAS NOT SENT is kept in .ravenseat/ntfy/state.json (git ignores the folder) and comes with the next question, unless it is answered
// first. One text that fails never stops the others. When a text still waits after its tries, a count is sent, so you hear of it. A 429 is
// waited for as long as ntfy says: here when that fits, else nothing is sent to that topic before then.
//
// NTFY_TOPIC is a secret: it is never printed or written to a file (only a hash of it is), and no redirect is followed.
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ENV_TOPIC = 'NTFY_TOPIC';
const ENV_TEXT = 'NTFY_QUESTION_TEXT';
const TOPIC = /^[A-Za-z0-9_-]{1,64}$/;

const COUNT_MS = 10_000; // for a count: both tries and the wait between them
const CLAIM_MS = COUNT_MS + 2_000; // an owner.needed run that is still sending after this was ended
const SAME_MS = 10_000; // an event has the time of the queue's last change, which can be a little later than its question
const RUN_MS = 30_000; // for a batch, under the 45 s in ravenseat-plugin.json
const REQUEST_MS = 5_000;
const BYTES_MAX = 3_500; // ntfy makes a file of a message over 4,096 bytes, without an error
const FAILS_MAX = 2; // so many texts in a row that fail end a run
const TRIES = 3; // Ravenseat gives a batch so many times, and logs the last one
const WAITING_MAX = 100;
const SEEN_MAX = 400;

const IDLE = 'Ravenseat: the queue is idle, nothing active or startable.';
const ON_BOARD = 'Answer it on the board.';
const SOME_CUT = 'Some of this is cut. Read all of it on the board first.';

const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The topic URL from the environment value, or null: a topic name, an https URL, or http only on this machine. */
export function topicUrl(value) {
  const v = String(value ?? '').trim();
  if (!v) return null;
  if (TOPIC.test(v)) return `https://ntfy.sh/${v}`;
  let u;
  try {
    u = new URL(v);
  } catch {
    return null;
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.username || u.password || !u.pathname.replace(/\//g, '')) return null; // without a path there is no topic
  return u.protocol === 'https:' || (u.protocol === 'http:' && local) ? u.href : null;
}

/** Is the text setting on? Anything but a clear yes is off. */
export const textOn = (env) => /^(on|1|true|yes)$/i.test(String(env[ENV_TEXT] ?? '').trim());

// ---- What is shown --------------------------------------------------------------------------------------------------------

/** The ping with a count only. kind: 'new ' for the questions that came since the last ping, else all that wait. */
export function countText(e, kind = '') {
  const n = Number(e?.counts?.waitingOnOwner);
  if (!Number.isInteger(n) || n < 0) return 'Ravenseat: the queue needs you';
  return `Ravenseat: ${n} ${kind}question${n === 1 ? '' : 's'} wait${n === 1 ? 's' : ''} on you`;
}

const bytes = (text) => Buffer.byteLength(text, 'utf8');

/** Text of at most max bytes, with a mark where it was cut, and never half a character. */
export function cut(v, max) {
  const text = String(v ?? '').trim();
  if (bytes(text) <= max) return text;
  let [out, left] = ['', max - bytes('…')];
  for (const c of text) {
    left -= bytes(c);
    if (left < 0) break;
    out += c;
  }
  return `${out}…`;
}

/** The ping with a question. The text is cut to what is left beside the choices, which are shown whole or not at all. */
export function questionText(task, d) {
  const choices = Array.isArray(d.choices) ? d.choices.map((c) => String(c).trim()) : [];
  const advice = typeof d.recommendation === 'string' ? d.recommendation.trim() : '';
  const best = choices.findIndex((c) => c.toLowerCase() === advice.toLowerCase());
  const head = `Question ${cut(d.question, 200)}${task ? ` (${cut(task, 200)})` : ''}`;
  let list = choices.map((c, i) => `${i + 1}. ${c}${i === best ? ' (recommended)' : ''}`).join('\n');
  const tooLong = bytes(list) > 1_500;
  if (tooLong) list = 'The choices are too long to show here.';
  const recommended = advice && best < 0 ? `Recommended: ${cut(advice, 600)}` : '';
  // 12: the line breaks between the parts.
  const text = cut(d.text, BYTES_MAX - 12 - bytes([head, list, recommended, SOME_CUT, ON_BOARD].join('')));
  const short = tooLong || text !== String(d.text ?? '').trim() || (recommended && recommended !== `Recommended: ${advice}`);
  return [`${head}\n${text}`, list, recommended, short ? SOME_CUT : ON_BOARD].filter(Boolean).join('\n\n');
}

// ---- Sending --------------------------------------------------------------------------------------------------------------

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** The wait in ms an answer names with Retry-After (seconds or a date), or null when it names none. */
export function waitOf(res, now) {
  const v = String(res.headers?.get?.('retry-after') ?? '').trim();
  if (/^\d+(\.\d+)?$/.test(v)) return Math.ceil(Number(v) * 1000);
  const at = Date.parse(v);
  return Number.isFinite(at) ? Math.max(0, at - now) : null;
}

/**
 * Sends one ping. Returns { ok: true }, or { ok: false, why, wait }, wait: the ms a 429 asks for, or null. Never throws: an error could hold the
 * address, which is a secret.
 */
async function ping(ctx, text, tag, ms) {
  try {
    const res = await ctx.send(ctx.url, { method: 'POST', headers: { Title: 'Ravenseat', Tags: tag }, body: text, redirect: 'error', signal: AbortSignal.timeout(Math.max(1, ms)) });
    if (res.status >= 200 && res.status < 300) return { ok: true };
    return { ok: false, status: res.status, why: `ntfy answered HTTP ${res.status}`, wait: res.status === 429 ? waitOf(res, ctx.now()) : null };
  } catch {
    return { ok: false, status: 0, why: 'ntfy does not answer', wait: null };
  }
}

/** One of a batch's pings, once more after a 429 when the wait fits in the run. */
async function pingOrWait(ctx, text, tag) {
  const r = await ping(ctx, text, tag, REQUEST_MS);
  if (!Number.isFinite(r.wait) || ctx.now() - ctx.began + r.wait >= RUN_MS) return r;
  await ctx.sleep(r.wait);
  return ping(ctx, text, tag, REQUEST_MS);
}

/** The ping of a direct event, once more after a 429 when the wait fits, and after a server error. Always ends well: a failure is one note in hooks.log. */
async function sendDirect(ctx, text) {
  const end = ctx.now() + COUNT_MS;
  const once = () => ping(ctx, text, 'bell', end - ctx.now());
  let r = await once();
  const wait = r.status >= 500 ? 1_000 : r.wait;
  if (!r.ok && Number.isFinite(wait) && ctx.now() + wait + 1_000 <= end) {
    await ctx.sleep(wait);
    r = await once();
  }
  return { ok: r.ok, code: 0, out: { note: r.ok ? 'ntfy: ping sent' : `ntfy: the ping was not sent (${r.why})` } };
}

// ---- What is kept ----------------------------------------------------------------------------------------------------------

const markOf = (url) => (url ? createHash('sha256').update(url).digest('hex').slice(0, 16) : null);

/** The JSON of a file, or null when it is not there or damaged: it is then started again. */
function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e?.code !== 'ENOENT' && !(e instanceof SyntaxError)) throw e;
    return null;
  }
}

/**
 * state.json, which only the background reader's runs write. waiting: what is not sent: { about, text, tries }, or { about, at } with the text
 * off, at: a time when the question was open. seen: the ids of the events that were taken, since a batch that failed comes again. told: the
 * questions that were taken. until: nothing is sent before this time. fails: the runs in a row that left something. mark: a hash of the topic's
 * address that until, fails and tries are for: with another address they start again; null: the reader has no address. textOn, counts: what the
 * reader sends. Without a url here, the file is given as it is.
 */
function readState(file, url) {
  const s = readJson(file);
  const list = (v) => (Array.isArray(v) ? v : []);
  const waiting = list(s?.waiting).filter((x) => isMap(x) && (typeof x.text === 'string' || Number.isFinite(x.at)));
  const state = { waiting, seen: list(s?.seen), told: list(s?.told), until: Number(s?.until) || 0, fails: Number(s?.fails) || 0, mark: s?.mark ?? null, textOn: s?.textOn === true, counts: s?.counts === true };
  const mark = markOf(url);
  if (!mark || mark === state.mark) return state;
  return { ...state, waiting: waiting.map((x) => ({ ...x, tries: 0 })), until: 0, fails: 0, mark };
}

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

/**
 * count.json, which only owner.needed writes, so the two never write over each other. at: when a count was last sent. sending: since when a run
 * is sending one, else 0.
 */
function readClaim(file) {
  const c = readJson(file);
  return { at: Number(c?.at) || 0, sending: Number(c?.sending) || 0 };
}

/** The time of the last count of owner.needed. One that is being sent now is waited for, since it can still fail. */
async function lastCount(ctx, file) {
  for (;;) {
    const { at, sending } = readClaim(file);
    if (Math.abs(ctx.now() - sending) >= CLAIM_MS) return at;
    await ctx.sleep(500);
  }
}

function takeEvents(state, events, on, now) {
  for (const e of events) {
    const d = isMap(e?.data) ? e.data : {};
    if (!d.question || state.seen.includes(e.id)) continue;
    const about = String(d.question);
    if (e.name === 'question.answered') state.waiting = state.waiting.filter((x) => x.about !== about);
    if (e.name === 'question.opened') {
      const again = state.told.includes(about); // a question can wait for a task and open again, with a new event
      const time = Date.parse(e.time);
      if (on) state.waiting.push({ about, text: questionText(e.task, d), tries: 0 });
      else if (!again) state.waiting.push({ about, at: Number.isFinite(time) ? Math.min(time, now) : now });
      if (!again) state.told.push(about);
    }
    state.seen.push(e.id);
  }
  state.waiting = state.waiting.slice(-WAITING_MAX);
  state.seen = state.seen.slice(-SEEN_MAX);
  state.told = state.told.slice(-SEEN_MAX);
}

// ---- A batch ---------------------------------------------------------------------------------------------------------------

/** Sends one count for all the new questions that wait. Returns the failure, or null. */
async function sendNew(ctx, state) {
  if (!state.waiting.length) return null;
  const r = await pingOrWait(ctx, countText({ counts: { waitingOnOwner: state.waiting.length } }, 'new '), 'bell');
  if (r.ok) {
    state.waiting = [];
    await ctx.save(state);
    return null;
  }
  if (Number.isFinite(r.wait)) state.until = ctx.now() + r.wait;
  return r;
}

/** Sends the texts that wait, those that failed last. Each is saved as sent at once. Returns the first failure: { about, why, wait }, or null. */
async function sendTexts(ctx, state) {
  let failure = null;
  let sent = false;
  let fails = 0;
  const failed = [];
  for (const x of [...state.waiting].sort((a, b) => a.tries - b.tries)) {
    if (fails === FAILS_MAX || ctx.now() - ctx.began >= RUN_MS) break;
    const r = await pingOrWait(ctx, x.text, 'question');
    if (r.ok) {
      sent = true;
      fails = 0;
      state.waiting.splice(state.waiting.indexOf(x), 1);
      await ctx.save(state);
      continue;
    }
    failure ??= { about: x.about, ...r };
    if (r.status === 429) {
      if (r.wait !== null) state.until = ctx.now() + r.wait;
      failure = { about: x.about, ...r };
      break; // it is about the topic or this computer, not about the text
    }
    x.tries += 1;
    fails += 1;
    failed.push(x);
  }
  // ntfy takes other texts, and this one failed before too: it was named in the log then.
  const all = state.waiting.length;
  if (sent) state.waiting = state.waiting.filter((x) => !failed.includes(x) || x.tries < TRIES);
  // When the tries of a text are over, a count says at least that a question waits. Once in a row of runs that leave a text.
  const over = state.fails === TRIES - 1 || (state.fails < TRIES && state.waiting.length < all);
  if (all && over && ctx.now() >= state.until) {
    await ping(ctx, countText({ counts: { waitingOnOwner: all } }), 'bell', REQUEST_MS);
  }
  return state.waiting.length ? failure : null;
}

/** A batch of events. Exit 1 makes Ravenseat give it again, and log the line the last time. */
async function takeBatch(ctx, events, on, { file, countFile, rename, sleep }) {
  const state = readState(file, ctx.url);
  let saved = JSON.stringify(state);
  ctx.save = async (s) => {
    const text = JSON.stringify(s);
    if (text !== saved) await writeState(file, s, { rename, sleep });
    saved = text;
  };
  if (on ? state.counts : state.textOn) Object.assign(state, { waiting: [], fails: 0 }); // the setting was changed: what waits is not sent either
  Object.assign(state, { textOn: on, counts: !on, mark: markOf(ctx.url) });
  takeEvents(state, events, on, ctx.now());
  const { fails } = state;
  if (!on) state.fails = 0; // this run tries again, so owner.needed leaves it to this run
  await ctx.save(state); // before count.json is read: owner.needed writes that one first and then reads this one, so one of them sees the other
  if (!on && state.waiting.length) {
    const at = await lastCount(ctx, countFile);
    state.waiting = state.waiting.filter((x) => x.at > at + SAME_MS);
  }
  const what = on ? 'the text of a question' : 'the count of new questions';
  let line = null;
  if (state.waiting.length && !ctx.url) line = `ntfy: ${ENV_TOPIC} is not set where the queue runs, or it is not a topic name or an https URL. Set it, and restart the background reader (see plugins.md).`;
  else if (state.waiting.length && ctx.now() < state.until) line = `ntfy: ntfy asked to wait, so ${what} is not sent yet. It comes with the first new question after that.`;
  else {
    const f = on ? await sendTexts(ctx, state) : await sendNew(ctx, state);
    const how = f && [401, 403].includes(f.status) ? 'The topic does not let you write to it.' : 'It is tried again with the next question.';
    if (f) line = `ntfy: ${on ? `the text of question ${cut(f.about, 200)}` : what} was not sent (${f.why}${f.wait ? `, and asks to wait ${Math.ceil(f.wait / 1000)} s` : ''}). ${how}`;
  }
  state.fails = line ? fails + 1 : 0;
  await ctx.save(state);
  // Logged once. A plugin whose batches keep failing would be paused, and this one works again when ntfy does.
  return line && state.fails <= TRIES ? { code: 1, err: line } : { code: 0 };
}

// ---- A direct event --------------------------------------------------------------------------------------------------------

const note = (text) => ({ code: 0, out: { note: `ntfy: ${text}` } });

/** owner.needed: the count, unless the background reader tells of each question itself. */
async function ownerNeeded(e, ctx, { file, countFile, rename, sleep }) {
  const began = ctx.now();
  const claim = async (c) => {
    try {
      await writeState(countFile, c, { rename, sleep });
    } catch {
      // The ping goes first. At worst the reader tells of the same question too.
    }
  };
  let last = 0;
  let state = null;
  try {
    last = readClaim(countFile).at;
  } catch {
    // As without a count before.
  }
  await claim({ at: last, sending: began }); // before the state is read, see takeBatch
  try {
    state = readState(file, null);
  } catch {
    // It says nothing about the reader, so the count is sent.
  }
  if (state?.mark !== markOf(ctx.url)) state = null; // the reader has no topic or another one, so it sends nothing to this one
  let quiet = null;
  if (state && ctx.now() < state.until) quiet = 'ntfy asked to wait, so no count sent';
  else if (state && (state.textOn || state.counts) && !(state.waiting.length && state.fails >= TRIES)) quiet = state.textOn ? `${ENV_TEXT} is on, so each question comes as a ping of its own; no count sent` : 'each new question is counted in a ping of its own, so no count sent';
  const r = quiet ? note(quiet) : await sendDirect(ctx, countText(e));
  await claim({ at: r.ok ? began : last, sending: 0 });
  return { code: r.code, out: r.out };
}

/** queue.idle, which Ravenseat fires once per idle period. The state is only read. No count: each question has had its own ping. */
async function idle(ctx, { file }) {
  let until = 0;
  try {
    until = readState(file, ctx.url).until;
  } catch {
    // It says nothing about a wait, so the ping is tried.
  }
  if (ctx.now() < until) return note('ntfy asked to wait, so the ping that the queue is idle was not sent');
  const { code, out } = await sendDirect(ctx, IDLE);
  return { code, out };
}

/**
 * One run of the plugin, for one batch or one direct event.
 * @param {object} e ravenseat.events.v1, or ravenseat.hook.v1 for owner.needed and queue.idle
 * @param {{ env?: object, dir?: string, send?: typeof fetch, now?: () => number, sleep?: (ms: number) => Promise<void>, rename?: typeof fs.promises.rename }} [o] dir: the plugin's folder
 * @returns {Promise<{ code: number, out?: { note: string }, err?: string }>}
 */
export async function run(e, { env = process.env, dir = env.RAVENSEAT_PLUGIN_DIR || path.dirname(fileURLToPath(import.meta.url)), send = fetch, now = Date.now, sleep = pause, rename = fs.promises.rename } = {}) {
  const ctx = { url: topicUrl(env[ENV_TOPIC]), send, now, sleep, began: now() };
  const data = path.resolve(dir, '..', '..', 'ntfy'); // dir is .ravenseat/hooks/ntfy
  const o = { file: path.join(data, 'state.json'), countFile: path.join(data, 'count.json'), rename, sleep };
  if (e?.schema === 'ravenseat.hook.v1') {
    if (!['owner.needed', 'queue.idle'].includes(e.event)) return note(`runs on owner.needed and queue.idle, not ${String(e.event).slice(0, 40)}; nothing sent`);
    if (!String(env[ENV_TOPIC] ?? '').trim()) return note(`${ENV_TOPIC} is not set, nothing sent`);
    if (!ctx.url) return note(`${ENV_TOPIC} is not a topic name or an https URL, nothing sent`);
    return e.event === 'queue.idle' ? idle(ctx, o) : ownerNeeded(e, ctx, o);
  }
  if (e?.schema !== 'ravenseat.events.v1' || !Array.isArray(e.events)) return note('the input is not an owner.needed or queue.idle event or a batch of events, nothing sent');
  try {
    return await takeBatch(ctx, e.events, textOn(env), o);
  } catch {
    return { code: 1, err: 'ntfy: its state file could not be read or saved.' };
  }
}

/** Reads the event from stdin, runs, prints. Never throws. Returns the exit code. */
export async function main({ stdin = process.stdin.setEncoding('utf8'), print = (l) => process.stdout.write(`${l}\n`), warn = (l) => process.stderr.write(`${l}\n`), ...o } = {}) {
  let e = null;
  try {
    let input = '';
    for await (const part of stdin) input += part;
    e = JSON.parse(input);
  } catch {
    e = null; // run says so
  }
  const r = await run(e, o);
  if (r.out) print(JSON.stringify(r.out));
  if (r.err) warn(r.err);
  return r.code;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) process.exitCode = await main();
