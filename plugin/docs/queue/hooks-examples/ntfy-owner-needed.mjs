// ntfy-owner-needed 1.1.0: a sample user hook for owner.needed (ravenseat.hook.v1, plugin/docs/queue/user-hooks.md).
//
// A phone ping through ntfy (https://ntfy.sh) when owner questions wait for you. The ping holds only a count: no task
// ids, titles, file names or paths, and never the topic or URL.
// Set NTFY_TOPIC in your environment: a topic name (sent to https://ntfy.sh/<topic>) or a full https URL of your own
// ntfy server's topic. A topic is a secret (anyone who knows it can read it), so keep it out of the script and the
// config. Without NTFY_TOPIC the hook sends nothing and answers one note line. A 429 or 5xx is tried once
// more, after the time the server asks for, when that fits. It never follows a redirect, stops after
// 10 s in all, and always exits 0: a failed ping is one note in hooks.log, the queue goes on.
// Plain Node 18+, no imports from Ravenseat: edit it freely.
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ENV = 'NTFY_TOPIC';
const TOPIC = /^[A-Za-z0-9_-]{1,64}$/;
const TIMEOUT_MS = 10_000; // both tries and the wait between them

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
  if (u.protocol === 'https:' || (u.protocol === 'http:' && local)) return u.href;
  return null;
}

/** The ping's text: a count only. */
export function messageFor(e) {
  const n = Number(e?.counts?.waitingOnOwner);
  const count = Number.isInteger(n) && n >= 0 ? n : null;
  if (count === null) return 'Ravenseat: the queue needs you';
  return `Ravenseat: ${count} question${count === 1 ? '' : 's'} wait${count === 1 ? 's' : ''} on you`;
}

/**
 * The one request for a payload, or { skip } with the reason. Nothing is sent here.
 * @param {object} e the ravenseat.hook.v1 payload
 * @param {Record<string, string|undefined>} env
 * @returns {{ url: string, init: RequestInit } | { skip: string }}
 */
export function requestFor(e, env = process.env) {
  if (e?.schema !== 'ravenseat.hook.v1') return { skip: 'ntfy-owner-needed: not a ravenseat.hook.v1 payload, nothing sent' };
  if (e.event !== 'owner.needed') return { skip: `ntfy-owner-needed: runs on owner.needed, not ${String(e.event).slice(0, 40)}; nothing sent` };
  const raw = env?.[ENV];
  if (!String(raw ?? '').trim()) return { skip: `ntfy-owner-needed: ${ENV} is not set, nothing sent` };
  const url = topicUrl(raw);
  if (!url) return { skip: `ntfy-owner-needed: ${ENV} is not a topic name or an https URL, nothing sent` };
  return {
    url,
    init: { method: 'POST', headers: { Title: 'Ravenseat', Tags: 'bell' }, body: messageFor(e), redirect: 'error' },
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
    note('ntfy-owner-needed: stdin was not one JSON object, nothing sent');
    return 0;
  }
  const req = requestFor(e, env);
  if ('skip' in req) {
    note(req.skip);
    return 0;
  }
  try {
    const res = await post(req, { send, now, sleep });
    note(res.ok ? 'ntfy-owner-needed: ping sent' : `ntfy-owner-needed: ntfy answered HTTP ${res.status}`);
  } catch (err) {
    // The error's name only: a message could hold the URL, and the URL is a secret.
    note(`ntfy-owner-needed: the ping failed (${err?.name ?? 'error'})`);
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href)
  process.exitCode = await main({ input: await readInput() });
