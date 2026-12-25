// ntfy 1.0.0: a phone ping through ntfy (https://ntfy.sh) when owner questions wait. It is the sample ntfy-owner-needed with one more
// setting. How to set it up: plugin/docs/queue/plugins.md, "ntfy". Plain Node 18+, no imports from Ravenseat: edit it freely.
//
// ONE WAY: an ntfy message does not say who sent it, so nothing is ever read from the topic. You answer on the board.
//
// WHAT IS SENT:
//   owner.needed           a count only: no text, task id, title, file name or path.
//   with NTFY_QUESTION_TEXT=on, each new question as a ping of its own instead: its text, its choices and the recommendation.
//                          A count then comes only when a text could not be sent. The background reader sends the texts, with the
//                          variables it was started with, so it says in the state file (textOn) that it does. Without that the count is sent.
// It is off unless you turn it on, since anyone who knows the name of a public topic can read it, and the server keeps it for hours.
//
// A TEXT THAT WAS NOT SENT is kept in .ravenseat/ntfy/state.json (git ignores the folder) and comes with the next question. It is dropped
// when the question is answered first. One text that fails never stops the others. When a text still waits after its tries, a count is sent, so
// you hear of it. A 429 is waited for as long as ntfy says: here when that fits, else nothing is sent to that topic before then.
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
const RUN_MS = 30_000; // for texts, under the 45 s in ravenseat-plugin.json
const REQUEST_MS = 5_000;
const BYTES_MAX = 3_500; // ntfy makes a file of a message over 4,096 bytes, without an error
const FAILS_MAX = 2; // so many texts in a row that fail end a run
const TRIES = 3; // Ravenseat gives a batch so many times, and logs the last one
const WAITING_MAX = 100;
const SEEN_MAX = 400;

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

/** The ping with a count only. */
export function countText(e) {
  const n = Number(e?.counts?.waitingOnOwner);
  if (!Number.isInteger(n) || n < 0) return 'Ravenseat: the queue needs you';
  return `Ravenseat: ${n} question${n === 1 ? '' : 's'} wait${n === 1 ? 's' : ''} on you`;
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

/** owner.needed: the count, once more after a 429 when the wait fits, and after a server error. Always ends well: a failure is one note in hooks.log. */
async function sendCount(ctx, e) {
  const end = ctx.now() + COUNT_MS;
  const once = () => ping(ctx, countText(e), 'bell', end - ctx.now());
  let r = await once();
  const wait = r.status >= 500 ? 1_000 : r.wait;
  if (!r.ok && Number.isFinite(wait) && ctx.now() + wait + 1_000 <= end) {
    await ctx.sleep(wait);
    r = await once();
  }
  return { code: 0, out: { note: r.ok ? 'ntfy: ping sent' : `ntfy: the ping was not sent (${r.why})` } };
}

// ---- The texts -------------------------------------------------------------------------------------------------------------

/**
 * waiting: the texts that are not sent: { about, text, tries }. seen: the ids of the events that were taken, since a batch that failed comes
 * again. until: nothing is sent before this time. fails: the runs in a row that left a text. mark: a hash of the topic's address that until,
 * fails and tries are for: with another address they start again. textOn: the background reader sends the texts.
 */
function readState(file, url) {
  let s = null;
  try {
    s = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e?.code !== 'ENOENT' && !(e instanceof SyntaxError)) throw e; // a damaged file is started again
  }
  const list = (v) => (Array.isArray(v) ? v : []);
  const waiting = list(s?.waiting).filter((x) => isMap(x) && typeof x.text === 'string');
  const state = { waiting, seen: list(s?.seen), until: Number(s?.until) || 0, fails: Number(s?.fails) || 0, mark: s?.mark ?? null, textOn: s?.textOn === true };
  const mark = url && createHash('sha256').update(url).digest('hex').slice(0, 16);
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

function takeEvents(state, events) {
  for (const e of events) {
    const d = isMap(e?.data) ? e.data : {};
    if (!d.question || state.seen.includes(e.id)) continue;
    const about = String(d.question);
    if (e.name === 'question.answered') state.waiting = state.waiting.filter((x) => x.about !== about);
    if (e.name === 'question.opened') state.waiting.push({ about, text: questionText(e.task, d), tries: 0 });
    state.seen.push(e.id);
  }
  state.waiting = state.waiting.slice(-WAITING_MAX);
  state.seen = state.seen.slice(-SEEN_MAX);
}

/** Sends the texts that wait, those that failed last. Each is saved as sent at once. Returns the first failure: { about, why, wait }, or null. */
async function sendTexts(ctx, state) {
  let failure = null;
  let sent = false;
  let fails = 0;
  const failed = [];
  for (const x of [...state.waiting].sort((a, b) => a.tries - b.tries)) {
    if (fails === FAILS_MAX || ctx.now() - ctx.began >= RUN_MS) break;
    let r = await ping(ctx, x.text, 'question', REQUEST_MS);
    if (r.wait !== undefined && r.wait !== null && ctx.now() - ctx.began + r.wait < RUN_MS) {
      await ctx.sleep(r.wait);
      r = await ping(ctx, x.text, 'question', REQUEST_MS);
    }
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
async function takeBatch(ctx, events, on, { file, rename, sleep }) {
  const state = readState(file, ctx.url);
  let saved = JSON.stringify(state);
  ctx.save = async (s) => {
    const text = JSON.stringify(s);
    if (text !== saved) await writeState(file, s, { rename, sleep });
    saved = text;
  };
  if (!on) {
    Object.assign(state, { waiting: [], fails: 0, textOn: false }); // the setting was turned off: what waits is not sent either
    await ctx.save(state);
    return { code: 0 };
  }
  state.textOn = true;
  takeEvents(state, events);
  await ctx.save(state);
  let line = null;
  if (state.waiting.length && !ctx.url) line = `ntfy: ${ENV_TOPIC} is not set where the queue runs, or it is not a topic name or an https URL. Set it, and restart the background reader (see plugins.md).`;
  else if (state.waiting.length && ctx.now() < state.until) line = 'ntfy: ntfy asked to wait, so the text of a question is not sent yet. It comes with the first new question after that.';
  else {
    const f = await sendTexts(ctx, state);
    const how = f && [401, 403].includes(f.status) ? 'The topic does not let you write to it.' : 'It is tried again with the next question.';
    if (f) line = `ntfy: the text of question ${cut(f.about, 200)} was not sent (${f.why}${f.wait ? `, and asks to wait ${Math.ceil(f.wait / 1000)} s` : ''}). ${how}`;
  }
  state.fails = line ? state.fails + 1 : 0;
  await ctx.save(state);
  // Logged once. A plugin whose batches keep failing would be paused, and this one works again when ntfy does.
  return line && state.fails <= TRIES ? { code: 1, err: line } : { code: 0 };
}

/**
 * One run of the plugin, for one batch or one owner.needed event.
 * @param {object} e ravenseat.events.v1, or ravenseat.hook.v1 for owner.needed
 * @param {{ env?: object, dir?: string, send?: typeof fetch, now?: () => number, sleep?: (ms: number) => Promise<void>, rename?: typeof fs.promises.rename }} [o] dir: the plugin's folder
 * @returns {Promise<{ code: number, out?: { note: string }, err?: string }>}
 */
export async function run(e, { env = process.env, dir = env.RAVENSEAT_PLUGIN_DIR || path.dirname(fileURLToPath(import.meta.url)), send = fetch, now = Date.now, sleep = pause, rename = fs.promises.rename } = {}) {
  const note = (text) => ({ code: 0, out: { note: `ntfy: ${text}` } });
  const ctx = { url: topicUrl(env[ENV_TOPIC]), send, now, sleep, began: now() };
  const on = textOn(env);
  const file = path.resolve(dir, '..', '..', 'ntfy', 'state.json'); // dir is .ravenseat/hooks/ntfy
  if (e?.schema === 'ravenseat.hook.v1') {
    if (e.event !== 'owner.needed') return note(`runs on owner.needed, not ${String(e.event).slice(0, 40)}; nothing sent`);
    if (!String(env[ENV_TOPIC] ?? '').trim()) return note(`${ENV_TOPIC} is not set, nothing sent`);
    if (!ctx.url) return note(`${ENV_TOPIC} is not a topic name or an https URL, nothing sent`);
    if (on) {
      let state;
      try {
        state = readState(file, ctx.url);
      } catch {
        state = null; // it says nothing about the texts, so the count is sent
      }
      if (state && now() < state.until) return note('ntfy asked to wait, so no count sent');
      const left = !state?.textOn || (state.waiting.length > 0 && state.fails >= TRIES);
      if (!left) return note(`${ENV_TEXT} is on, so each question comes as a ping of its own; no count sent`);
    }
    return sendCount(ctx, e);
  }
  if (e?.schema !== 'ravenseat.events.v1' || !Array.isArray(e.events)) return note('the input is not an owner.needed event or a batch of events, nothing sent');
  try {
    return await takeBatch(ctx, e.events, on, { file, rename, sleep });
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
