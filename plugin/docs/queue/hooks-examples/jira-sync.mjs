// jira-sync: a sample user hook for task.added, after.merge and after.push (ravenseat.hook.v1,
// plugin/docs/queue/user-hooks.md). It keeps one Jira issue per queue task (Jira Cloud REST API v3).
//
// Which queue field goes where:
//   task.added   task.id + task.title  -> summary "<id>: <title>"; task.class -> label "class-<class>" and the description
//                "[ENG-12]" in task.title -> links that existing issue instead of creating one
//   after.merge  task.mergeSha          -> the first transition into the "done" status category, comment "Merged in <sha>"
//   after.push   push.sha + push.branch -> comment "Pushed <sha> to <branch>" on each merged issue not yet commented
//                (after.push needs push.ciWatch on)
// The task-to-issue link is kept in .ravenseat/hooks/jira-sync.json in the project root (issue keys and shas only).
//
// Set in your environment: JIRA_BASE_URL (https://<site>.atlassian.net), JIRA_EMAIL, JIRA_API_TOKEN and JIRA_PROJECT (the
// project key, such as ENG); JIRA_ISSUE_TYPE is optional (default Task). The token is a secret: keep it out of the
// script and the config. It is only sent in the Authorization header to JIRA_BASE_URL and never printed or written to a
// file. With one of the four missing the hook reads and writes nothing, sends nothing and answers one note line. It
// never follows a redirect, stops each request after 10 s and always exits 0: a failure is one note in hooks.log, the
// queue goes on. Plain Node 18+, no imports from Ravenseat: edit it freely.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const NAME = 'jira-sync';
const ENV_URL = 'JIRA_BASE_URL';
const ENV_EMAIL = 'JIRA_EMAIL';
const ENV_TOKEN = 'JIRA_API_TOKEN';
const ENV_PROJECT = 'JIRA_PROJECT';
const ENV_TYPE = 'JIRA_ISSUE_TYPE';
const TIMEOUT_MS = 10_000;
const PUSH_MAX = 10;
const EVENTS = ['task.added', 'after.merge', 'after.push'];

/** A failure whose message is safe to print (it never holds the token, the URL or a response body). */
class Quiet extends Error {}

/** One line of text: control characters become spaces, at most max characters. */
export function clean(v, max = 200) {
  return Array.from(String(v ?? ''), (c) => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? ' ' : c))
    .join('')
    .trim()
    .slice(0, max);
}

/** A commit sha (7 to 64 hex characters), or null. */
export function shaOf(v) {
  const s = String(v ?? '').trim();
  return /^[0-9a-f]{7,64}$/i.test(s) ? s : null;
}

/** The existing issue a title names as "[ENG-12]", or null. */
export function linkedKey(title) {
  const m = /\[([A-Z][A-Z0-9_]{0,9}-\d{1,9})\]/.exec(String(title ?? ''));
  return m ? m[1] : null;
}

/** The site URL from the environment value without a trailing slash, or null: https, no user or password in it. */
export function baseUrl(value) {
  let u;
  try {
    u = new URL(String(value ?? '').trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash) return null;
  return u.href.replace(/\/+$/, '');
}

/** The settings from the environment, or { skip } with the reason. Names only in the reason, never a value. */
export function configFrom(env = process.env) {
  const get = (k) => String(env?.[k] ?? '').trim();
  const missing = [ENV_URL, ENV_EMAIL, ENV_TOKEN, ENV_PROJECT].filter((k) => !get(k));
  if (missing.length) return { skip: `${NAME}: ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not set, nothing sent` };
  const base = baseUrl(get(ENV_URL));
  if (!base) return { skip: `${NAME}: ${ENV_URL} is not an https URL, nothing sent` };
  const project = get(ENV_PROJECT);
  if (!/^[A-Z][A-Z0-9_]{1,9}$/.test(project)) return { skip: `${NAME}: ${ENV_PROJECT} is not a project key, nothing sent` };
  const auth = `Basic ${Buffer.from(`${get(ENV_EMAIL)}:${get(ENV_TOKEN)}`).toString('base64')}`;
  return { base, auth, project, type: clean(get(ENV_TYPE), 60) || 'Task' };
}

/** The link file: <root>/.ravenseat/hooks/jira-sync.json. */
export function linkFile(root) {
  return path.join(root, '.ravenseat', 'hooks', `${NAME}.json`);
}

/** The links ({ tasks: { <task id>: { issue, merged?, pushed? } } }); an empty set when missing or broken. */
export function readLinks(file) {
  try {
    const o = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (o && typeof o.tasks === 'object' && !Array.isArray(o.tasks)) return o;
  } catch {
    // missing or broken: start empty
  }
  return { tasks: {} };
}

/**
 * Writes the links atomically: a temp file in the same folder, then a rename over the old one, so a crash or a second
 * hook run mid-write never leaves a half file (a broken one would be read as empty and the next event would create a
 * second issue). On Windows a rename fails while a reader holds the file (EPERM, EBUSY, EACCES): it is tried again a
 * few times. The temp file is removed when the write fails.
 * @param {{ mkdirSync: Function, writeFileSync: Function, rename: Function, rmSync: Function }} [io] the file calls (tests)
 */
export async function writeLinks(file, links, io = IO) {
  io.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    io.writeFileSync(tmp, `${JSON.stringify(links, null, 2)}\n`);
    for (let i = 0; ; i++) {
      try {
        await io.rename(tmp, file);
        return;
      } catch (e) {
        if (i >= RENAME_TRIES - 1 || !['EPERM', 'EBUSY', 'EACCES'].includes(e?.code)) throw e;
        await new Promise((r) => setTimeout(r, 50 * (i + 1)));
      }
    }
  } catch (e) {
    io.rmSync(tmp, { force: true });
    throw e;
  }
}

const RENAME_TRIES = 5;
const IO = {
  mkdirSync: (...a) => fs.mkdirSync(...a),
  writeFileSync: (...a) => fs.writeFileSync(...a),
  rename: (...a) => fs.promises.rename(...a),
  rmSync: (...a) => fs.rmSync(...a),
};

/** Jira's document format for one paragraph of plain text. */
export function adf(text) {
  return { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] };
}

/** One REST call; the JSON answer (null when empty). Throws Quiet with the HTTP status; never the token or the body. */
export async function call(send, cfg, method, apiPath, body) {
  const res = await send(`${cfg.base}/rest/api/3/${apiPath}`, {
    method,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: cfg.auth },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Quiet(`Jira answered HTTP ${res.status}`);
  if (res.status === 204) return null;
  try {
    return await res.json();
  } catch {
    return null;
  }
}

const issuePath = (key) => `issue/${encodeURIComponent(key)}`;

async function onAdded(e, cfg, send, links) {
  const id = clean(e.task?.id, 40);
  if (!id) return 'no task id in the payload, nothing sent';
  if (links.tasks[id]) return `${id} is already linked to ${links.tasks[id].issue}`;
  const title = clean(e.task?.title);
  const known = linkedKey(title);
  if (known) {
    const d = await call(send, cfg, 'GET', `${issuePath(known)}?fields=summary`);
    links.tasks[id] = { issue: clean(d?.key, 30) || known };
    return `linked ${id} to ${links.tasks[id].issue}`;
  }
  const cls = clean(e.task?.class, 10) || '?';
  const fields = {
    project: { key: cfg.project },
    issuetype: { name: cfg.type },
    summary: `${id}: ${title || id}`.slice(0, 250),
    description: adf(`Ravenseat task ${id} (class ${cls}).`),
    labels: ['ravenseat', `class-${cls.replace(/[^A-Za-z0-9_-]/g, '_')}`],
  };
  const d = await call(send, cfg, 'POST', 'issue', { fields });
  const key = clean(d?.key, 30);
  if (!key) throw new Quiet('Jira did not create the issue');
  links.tasks[id] = { issue: key };
  return `created ${key} for ${id}`;
}

async function onMerged(e, cfg, send, links) {
  const id = clean(e.task?.id, 40);
  const link = id ? links.tasks[id] : null;
  if (!link) return `no linked issue for ${id || 'the task'}, nothing sent`;
  const sha = shaOf(e.task?.mergeSha);
  const d = await call(send, cfg, 'GET', `${issuePath(link.issue)}/transitions`);
  const done = (Array.isArray(d?.transitions) ? d.transitions : []).find((t) => t?.to?.statusCategory?.key === 'done');
  if (done?.id) await call(send, cfg, 'POST', `${issuePath(link.issue)}/transitions`, { transition: { id: String(done.id) } });
  await call(send, cfg, 'POST', `${issuePath(link.issue)}/comment`, { body: adf(sha ? `Merged in ${sha}.` : 'Merged.') });
  link.merged = sha ?? 'merged';
  return `${link.issue} ${done?.id ? 'moved to done' : 'has no transition to done, commented only'}${sha ? ` (${sha.slice(0, 7)})` : ''}`;
}

async function onPushed(e, cfg, send, links) {
  const sha = shaOf(e.push?.sha);
  if (!sha) return 'no push sha in the payload, nothing sent';
  const branch = clean(e.push?.branch, 100) || 'the base branch';
  const open = Object.values(links.tasks).filter((l) => l?.merged && !l.pushed);
  if (!open.length) return 'no merged issue waits for a push, nothing sent';
  const now = open.slice(0, PUSH_MAX);
  for (const link of now) {
    await call(send, cfg, 'POST', `${issuePath(link.issue)}/comment`, { body: adf(`Pushed ${sha} to ${branch}.`) });
    link.pushed = sha;
  }
  const rest = open.length - now.length;
  return `commented the push ${sha.slice(0, 7)} on ${now.length} issue${now.length === 1 ? '' : 's'}${rest ? ` (${rest} on the next push)` : ''}`;
}

/**
 * Handles one payload object; returns the note text. Reads and writes the link file only when the settings are set.
 * @param {object} e the ravenseat.hook.v1 payload
 * @param {{ env?: object, send?: typeof fetch, root?: string }} o
 */
export async function run(e, { env = process.env, send = fetch, root } = {}) {
  if (e?.schema !== 'ravenseat.hook.v1') return `${NAME}: not a ravenseat.hook.v1 payload, nothing sent`;
  if (!EVENTS.includes(e.event)) return `${NAME}: runs on ${EVENTS.join(', ')}, not ${clean(e.event, 40)}; nothing sent`;
  const cfg = configFrom(env);
  if ('skip' in cfg) return cfg.skip;
  const file = linkFile(root || e.projectRoot || process.cwd());
  const links = readLinks(file);
  const before = JSON.stringify(links);
  const step = e.event === 'task.added' ? onAdded : e.event === 'after.merge' ? onMerged : onPushed;
  try {
    return `${NAME}: ${await step(e, cfg, send, links)}`;
  } catch (err) {
    // A Quiet message is ours; anything else gives its name only (a message could hold the URL or the header).
    return `${NAME}: ${err instanceof Quiet ? err.message : `the request failed (${err?.name ?? 'error'})`}`;
  } finally {
    // Whatever was done before a failure is kept, so a retry does not create a second issue.
    if (JSON.stringify(links) !== before) {
      try {
        await writeLinks(file, links);
      } catch {
        // a lost link file only means a later event finds no link
      }
    }
  }
}

/** stdin as text. */
export async function readInput(stream = process.stdin) {
  let input = '';
  for await (const chunk of stream) input += chunk;
  return input;
}

/**
 * Reads the payload text, does the event's step, prints one JSON note line. Always resolves 0.
 * @param {{ input: string, env?: object, send?: typeof fetch, root?: string, out?: (line: string) => void }} o
 */
export async function main({ input, env = process.env, send = fetch, root, out = (l) => process.stdout.write(`${l}\n`) }) {
  let e;
  try {
    e = JSON.parse(input);
  } catch {
    out(JSON.stringify({ note: `${NAME}: stdin was not one JSON object, nothing sent` }));
    return 0;
  }
  out(JSON.stringify({ note: await run(e, { env, send, root }) }));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href)
  process.exitCode = await main({ input: await readInput() });
