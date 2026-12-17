// slack-queue-idle: a sample user hook for queue.idle (ravenseat.hook.v1, plugin/docs/queue/user-hooks.md).
//
// A Slack message through an incoming webhook when the queue has nothing left to do (nothing active, nothing
// startable). The message holds only counts: no task ids, titles, file names or paths.
// Set SLACK_WEBHOOK_URL in your environment (https only). A webhook URL is a secret: keep it out of the script and the
// config. Without it the hook sends nothing and answers one note line. It never follows a redirect, stops after 10 s,
// and always exits 0: a failed message is one note in hooks.log, the queue goes on.
// Plain Node 18+, no imports from Ravenseat: edit it freely.
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ENV = 'SLACK_WEBHOOK_URL';
const TIMEOUT_MS = 10_000;

/** The webhook URL from the environment value, or null: https only, no user or password in it. */
export function webhookUrl(value) {
  const v = String(value ?? '').trim();
  if (!v) return null;
  let u;
  try {
    u = new URL(v);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  return u.href;
}

/** The message text: counts only. */
export function messageFor(e) {
  const n = Number(e?.counts?.waitingOnOwner);
  const waiting = Number.isInteger(n) && n > 0 ? ` ${n} question${n === 1 ? '' : 's'} wait${n === 1 ? 's' : ''} on you.` : '';
  return `Ravenseat: the queue is idle, nothing active or startable.${waiting}`;
}

/**
 * The one request for a payload, or { skip } with the reason. Nothing is sent here.
 * @param {object} e the ravenseat.hook.v1 payload
 * @param {Record<string, string|undefined>} env
 * @returns {{ url: string, init: RequestInit } | { skip: string }}
 */
export function requestFor(e, env = process.env) {
  if (e?.schema !== 'ravenseat.hook.v1') return { skip: 'slack-queue-idle: not a ravenseat.hook.v1 payload, nothing sent' };
  if (e.event !== 'queue.idle') return { skip: `slack-queue-idle: runs on queue.idle, not ${String(e.event).slice(0, 40)}; nothing sent` };
  const raw = env?.[ENV];
  if (!String(raw ?? '').trim()) return { skip: `slack-queue-idle: ${ENV} is not set, nothing sent` };
  const url = webhookUrl(raw);
  if (!url) return { skip: `slack-queue-idle: ${ENV} is not an https URL, nothing sent` };
  return {
    url,
    init: {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: messageFor(e) }),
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

/**
 * Reads the payload text, sends at most one request, prints one JSON note line. Always resolves 0.
 * @param {{ input: string, env?: object, send?: typeof fetch, out?: (line: string) => void }} o
 */
export async function main({ input, env = process.env, send = fetch, out = (l) => process.stdout.write(`${l}\n`) }) {
  const note = (text) => out(JSON.stringify({ note: text }));
  let e;
  try {
    e = JSON.parse(input);
  } catch {
    note('slack-queue-idle: stdin was not one JSON object, nothing sent');
    return 0;
  }
  const req = requestFor(e, env);
  if ('skip' in req) {
    note(req.skip);
    return 0;
  }
  try {
    const res = await send(req.url, { ...req.init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    note(res.ok ? 'slack-queue-idle: message sent' : `slack-queue-idle: Slack answered HTTP ${res.status}`);
  } catch (err) {
    // The error's name only: a message could hold the URL, and the URL is a secret.
    note(`slack-queue-idle: the message failed (${err?.name ?? 'error'})`);
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href)
  process.exitCode = await main({ input: await readInput() });
