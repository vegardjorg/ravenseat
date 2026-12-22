// linear-sync: a sample user hook for task.added, after.merge and after.push (ravenseat.hook.v1,
// plugin/docs/queue/user-hooks.md). It keeps one Linear issue per queue task.
//
// Which queue field goes where:
//   task.added   task.id + task.title  -> issue title "<id>: <title>"; task.class -> the description line
//                "[ENG-12]" in task.title -> links that existing issue instead of creating one
//   after.merge  task.mergeSha          -> the issue moves to the team's first "completed" state, comment "Merged in <sha>"
//   after.push   push.sha + push.branch -> comment "Pushed <sha> to <branch>" on each merged issue not yet commented
//                (after.push needs push.ciWatch on)
// The task-to-issue link is kept in .ravenseat/hooks/linear-sync.json in the project root (issue ids and shas only).
//
// Set LINEAR_API_KEY in your environment (a personal API key). LINEAR_TEAM_ID is optional: without it the key must see
// exactly one team. The key is a secret: keep it out of the script and the config. It is only sent in the
// Authorization header to api.linear.app and never printed or written to a file. Without it the hook reads and writes
// nothing, sends nothing and answers one note line. It never follows a redirect, stops each request after 10 s and
// always exits 0: a failure is one note in hooks.log, the queue goes on. Plain Node 18+, no imports from Ravenseat:
// edit it freely.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const NAME = 'linear-sync';
const ENV_KEY = 'LINEAR_API_KEY';
const ENV_TEAM = 'LINEAR_TEAM_ID';
const API = 'https://api.linear.app/graphql';
const TIMEOUT_MS = 10_000;
const PUSH_MAX = 10;
const EVENTS = ['task.added', 'after.merge', 'after.push'];

/** A failure whose message is safe to print (it never holds the key or a response body). */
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
  const m = /\[([A-Z][A-Z0-9]{0,9}-\d{1,9})\]/.exec(String(title ?? ''));
  return m ? m[1] : null;
}

/** The settings from the environment, or { skip } with the reason. Names only in the reason, never a value. */
export function configFrom(env = process.env) {
  const key = String(env?.[ENV_KEY] ?? '').trim();
  if (!key) return { skip: `${NAME}: ${ENV_KEY} is not set, nothing sent` };
  const team = String(env?.[ENV_TEAM] ?? '').trim() || null;
  return { key, team };
}

/** The link file: <root>/.ravenseat/hooks/linear-sync.json. */
export function linkFile(root) {
  return path.join(root, '.ravenseat', 'hooks', `${NAME}.json`);
}

/** The links ({ tasks: { <task id>: { issue, issueId, merged?, pushed? } } }); an empty set when missing or broken. */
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
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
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
    try {
      io.rmSync(tmp, { force: true });
    } catch {
      // the temp file stays; the first error is the one that says why the write failed
    }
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

/** One GraphQL call. Throws Quiet with the HTTP status or "an error"; never the key or the response text. */
export async function gql(send, key, query, variables = {}) {
  const res = await send(API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: key },
    body: JSON.stringify({ query, variables }),
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Quiet(`Linear answered HTTP ${res.status}`);
  let body;
  try {
    body = await res.json();
  } catch {
    throw new Quiet('Linear answered something other than JSON');
  }
  if (Array.isArray(body?.errors) && body.errors.length) throw new Quiet('Linear answered with an error');
  return body?.data ?? {};
}

const Q_ISSUE = 'query($id: String!) { issue(id: $id) { id identifier } }';
const Q_TEAMS = 'query { teams(first: 2) { nodes { id } } }';
const M_CREATE = 'mutation($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { id identifier } } }';
const Q_DONE = 'query($id: String!) { issue(id: $id) { team { states(filter: { type: { eq: "completed" } }, first: 1) { nodes { id } } } } }';
const M_UPDATE = 'mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }';
const M_COMMENT = 'mutation($input: CommentCreateInput!) { commentCreate(input: $input) { success } }';

async function onAdded(e, cfg, send, links) {
  const id = clean(e.task?.id, 40);
  if (!id) return { note: 'no task id in the payload, nothing sent' };
  if (links.tasks[id]) return { note: `${id} is already linked to ${links.tasks[id].issue}` };
  const title = clean(e.task?.title);
  const known = linkedKey(title);
  if (known) {
    const d = await gql(send, cfg.key, Q_ISSUE, { id: known });
    if (!d.issue?.id) throw new Quiet(`Linear has no issue ${known}`);
    links.tasks[id] = { issue: d.issue.identifier ?? known, issueId: d.issue.id };
    return { note: `linked ${id} to ${links.tasks[id].issue}` };
  }
  let teamId = cfg.team;
  if (!teamId) {
    const nodes = (await gql(send, cfg.key, Q_TEAMS)).teams?.nodes ?? [];
    if (nodes.length !== 1) return { note: `the key sees ${nodes.length === 0 ? 'no team' : 'more than one team'}: set ${ENV_TEAM}, nothing created` };
    teamId = nodes[0].id;
  }
  const cls = clean(e.task?.class, 10) || '?';
  const input = { teamId, title: `${id}: ${title || id}`.slice(0, 250), description: `Ravenseat task ${id} (class ${cls}).` };
  const d = await gql(send, cfg.key, M_CREATE, { input });
  const issue = d.issueCreate?.issue;
  if (!d.issueCreate?.success || !issue?.id) throw new Quiet('Linear did not create the issue');
  links.tasks[id] = { issue: issue.identifier ?? issue.id, issueId: issue.id };
  return { note: `created ${links.tasks[id].issue} for ${id}` };
}

async function onMerged(e, cfg, send, links) {
  const id = clean(e.task?.id, 40);
  const link = id ? links.tasks[id] : null;
  if (!link) return { note: `no linked issue for ${id || 'the task'}, nothing sent` };
  const sha = shaOf(e.task?.mergeSha);
  const nodes = (await gql(send, cfg.key, Q_DONE, { id: link.issueId })).issue?.team?.states?.nodes ?? [];
  let moved = false;
  if (nodes[0]?.id) {
    const u = await gql(send, cfg.key, M_UPDATE, { id: link.issueId, input: { stateId: nodes[0].id } });
    moved = Boolean(u.issueUpdate?.success);
  }
  const body = sha ? `Merged in ${sha}.` : 'Merged.';
  await gql(send, cfg.key, M_COMMENT, { input: { issueId: link.issueId, body } });
  link.merged = sha ?? 'merged';
  return { note: `${link.issue} ${moved ? 'moved to done' : 'has no completed state, commented only'}${sha ? ` (${sha.slice(0, 7)})` : ''}` };
}

async function onPushed(e, cfg, send, links) {
  const sha = shaOf(e.push?.sha);
  if (!sha) return { note: 'no push sha in the payload, nothing sent' };
  const branch = clean(e.push?.branch, 100) || 'the base branch';
  const open = Object.values(links.tasks).filter((l) => l?.merged && !l.pushed);
  if (!open.length) return { note: 'no merged issue waits for a push, nothing sent' };
  const now = open.slice(0, PUSH_MAX);
  for (const link of now) {
    await gql(send, cfg.key, M_COMMENT, { input: { issueId: link.issueId, body: `Pushed ${sha} to ${branch}.` } });
    link.pushed = sha;
  }
  const rest = open.length - now.length;
  return { note: `commented the push ${sha.slice(0, 7)} on ${now.length} issue${now.length === 1 ? '' : 's'}${rest ? ` (${rest} on the next push)` : ''}` };
}

/**
 * Handles one payload object; returns the note text. Reads and writes the link file only when the key is set.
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
  let r;
  try {
    r = await step(e, cfg, send, links);
  } catch (err) {
    // A Quiet message is ours; anything else gives its name only (a message could hold the request).
    return `${NAME}: ${err instanceof Quiet ? err.message : `the request failed (${err?.name ?? 'error'})`}`;
  } finally {
    // Whatever was done before a failure is kept, so a retry does not create a second issue.
    if (JSON.stringify(links) !== before) {
      try {
        await writeLinks(file, links);
      } catch {
        // the note below says what was done; a lost link file only means a later event finds no link
      }
    }
  }
  return `${NAME}: ${r.note}`;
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
