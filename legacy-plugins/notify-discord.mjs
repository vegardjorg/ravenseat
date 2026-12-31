// notify-discord 1.1.0: a sample user hook for owner.needed and queue.idle (ravenseat.hook.v1,
// plugin/docs/queue/user-hooks.md).
//
// A Discord message through a channel webhook when owner questions wait on you, and when the queue has nothing left to
// do. The message holds only the count: no task ids, titles, file names or paths.
// Set DISCORD_WEBHOOK_URL in your environment (https, discord.com or discordapp.com only). A webhook URL is a secret:
// keep it out of the script and the config, and it is never printed. Without it the hook sends nothing and answers one
// note line. A 429 or 5xx is tried once more, after the time Discord asks for, when that fits. It never follows a
// redirect, stops after 10 s in all, and always exits 0: a failed message is one note in
// hooks.log, the queue goes on. Plain Node 18+, no imports from Ravenseat: edit it freely.
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ENV = 'DISCORD_WEBHOOK_URL';
const HOSTS = ['discord.com', 'discordapp.com', 'canary.discord.com', 'ptb.discord.com'];
const EVENTS = ['owner.needed', 'queue.idle'];
const AGENT = 'DiscordBot (https://github.com/vegardjorg/ravenseat, 1.1.0)'; // Discord asks for this form, and may block a request without it
const TIMEOUT_MS = 10_000; // both tries and the wait between them

/** The webhook URL from the environment value, or null: https on a Discord host, no user or password in it. */
export function webhookUrl(value) {
  const v = String(value ?? '').trim();
  if (!v) return null;
  let u;
  try {
    u = new URL(v);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password || !HOSTS.includes(u.hostname)) return null;
  return u.href;
}

/** The message text: the count only. */
export function messageFor(e) {
  const n = Number(e?.counts?.waitingOnOwner);
  const waiting = Number.isInteger(n) && n > 0 ? ` ${n} question${n === 1 ? '' : 's'} wait${n === 1 ? 's' : ''} on you.` : '';
  if (e?.event === 'queue.idle') return `Ravenseat: the queue is idle, nothing active or startable.${waiting}`;
  return `Ravenseat:${waiting || ' questions wait on you.'}`;
}

/**
 * The one request for a payload, or { skip } with the reason. Nothing is sent here.
 * @returns {{ url: string, init: RequestInit } | { skip: string }}
 */
export function requestFor(e, env = process.env) {
  if (e?.schema !== 'ravenseat.hook.v1') return { skip: 'notify-discord: not a ravenseat.hook.v1 payload, nothing sent' };
  if (!EVENTS.includes(e.event)) return { skip: `notify-discord: runs on ${EVENTS.join(' and ')}, not ${String(e.event).slice(0, 40)}; nothing sent` };
  const raw = env?.[ENV];
  if (!String(raw ?? '').trim()) return { skip: `notify-discord: ${ENV} is not set, nothing sent` };
  const url = webhookUrl(raw);
  if (!url) return { skip: `notify-discord: ${ENV} is not an https Discord webhook URL, nothing sent` };
  return {
    url,
    init: {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': AGENT },
      // allowed_mentions empty: the text can never ping @everyone or a role.
      body: JSON.stringify({ content: messageFor(e), allowed_mentions: { parse: [] } }),
      redirect: 'error',
    },
  };
}

/** stdin as text. */
export async function readInput(stream = process.stdin) {
  let input = '';
  for await (const chunk of stream) input += chunk;
  return input;
}

const pauseFor = (ms) => new Promise((r) => setTimeout(r, ms));

/** The wait in ms an answer asks for with Retry-After (seconds or a date); 1 s when it names none. */
export function waitOf(res, now) {
  const v = String(res.headers?.get?.('retry-after') ?? '').trim();
  if (/^\d+(\.\d+)?$/.test(v)) return Math.ceil(Number(v) * 1000);
  const at = Date.parse(v);
  return Number.isFinite(at) ? Math.max(0, at - now) : 1_000;
}

/** Sends the request, once more on 429 or 5xx when the wait and a second try fit in TIMEOUT_MS. Returns the last answer. */
async function post({ url, init }, { send, now, sleep }) {
  const end = now() + TIMEOUT_MS;
  const once = () => send(url, { ...init, signal: AbortSignal.timeout(Math.max(1, end - now())) });
  const res = await once();
  if (res.status !== 429 && !(res.status >= 500)) return res;
  const wait = waitOf(res, now());
  if (now() + wait + 1_000 > end) return res;
  await sleep(wait);
  return once();
}

/**
 * Reads the payload text, sends the request (at most two tries), prints one JSON note line. Always resolves 0.
 * @param {{ input: string, env?: object, send?: typeof fetch, now?: () => number, sleep?: (ms: number) => Promise<void>, out?: (line: string) => void }} o
 */
export async function main({ input, env = process.env, send = fetch, now = Date.now, sleep = pauseFor, out = (l) => process.stdout.write(`${l}\n`) }) {
  const note = (text) => out(JSON.stringify({ note: text }));
  let e;
  try {
    e = JSON.parse(input);
  } catch {
    note('notify-discord: stdin was not one JSON object, nothing sent');
    return 0;
  }
  const req = requestFor(e, env);
  if ('skip' in req) {
    note(req.skip);
    return 0;
  }
  try {
    const res = await post(req, { send, now, sleep });
    note(res.ok ? 'notify-discord: message sent' : `notify-discord: Discord answered HTTP ${res.status}`);
  } catch (err) {
    // The error's name only: a message could hold the URL, and the URL is a secret.
    note(`notify-discord: the message failed (${err?.name ?? 'error'})`);
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href)
  process.exitCode = await main({ input: await readInput() });
