// linear-sync 1.3.0: a sample user hook for task.added, after.merge and after.push (ravenseat.hook.v1,
// plugin/docs/queue/user-hooks.md). It keeps one Linear issue per queue task.
//
// Which queue field goes where:
//   task.added   task.id + task.title  -> issue title "<id>: <title>"; task.class -> the description line
//                "[ENG-12]" in task.title -> links that existing issue instead of creating one
//   after.merge  task.mergeSha          -> the issue moves to the team's first "completed" state, comment "Merged in <sha>"
//   after.push   push.sha + push.branch -> comment "Pushed <sha> to <branch>" on each merged issue not yet commented
//                (after.push needs push.ciWatch on)
// The task-to-issue link is kept in .ravenseat/hooks/linear-sync.json in the project root: issue ids and shas, and the
// title and class of a task whose issue is not created yet. One run at a time uses the file (linear-sync.json.lock).
//
// Use this or the plugin `linear` (issues become tasks), not both. A task the plugin imported gets no issue from here, and
// an issue it has is not linked (.ravenseat/linear/linear.json, only read).
//
// When Linear is down: what could not be done is kept in that file and done at the next event for the queue. A create
// that may have worked is looked up before it is sent again, so there is never a second issue. A 429 or 5xx is tried once
// more in the same run, after the time Linear asks for, when that fits in the 25 s one run may take.
//
// Set LINEAR_API_KEY in your environment (a personal API key). LINEAR_TEAM_ID is optional: without it the key must see
// exactly one team. The key is a secret: keep it out of the script and the config. It is only sent in the
// Authorization header to api.linear.app and never printed or written to a file. Without it the hook reads and writes
// nothing, sends nothing and answers one note line. It never follows a redirect, stops each request after 10 s and
// always exits 0: a failure is one note in hooks.log, with Linear's own reason when it refused something, and the queue goes on. Plain Node 18+, no imports from Ravenseat:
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
const BUDGET_MS = 25_000; // one run, under the 30 s a hook gets by default
const RETRY_WAIT_MS = 1_000; // before the second try when the service names no time
const LOCK_WAIT_MS = 10_000;
const LOCK_STALE_MS = 60_000; // no run lasts this long, so an older lock was left by one that died
const PUSH_MAX = 10;
const MORE_MAX = 5; // tasks from earlier events per run
const REFUSED_MAX = 10; // then work that Linear refuses is given up
const EVENTS = ['task.added', 'after.merge', 'after.push'];

/**
 * A failure whose message is safe to print (it never holds the key or a whole answer; reasonText). status: the HTTP status; after:
 * the wait the service asks for, in ms; stop: the service or the disk is in trouble, so other work would fail too.
 */
class Quiet extends Error {
  constructor(message, { status = 0, after = null, stop = false } = {}) {
    super(message);
    Object.assign(this, { status, after, stop });
  }
}

/** One line of text: control characters become spaces, at most max characters. */
export function clean(v, max = 200) {
  return Array.from(String(v ?? ''), (c) => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? ' ' : c))
    .join('')
    .trim()
    .slice(0, max);
}

/**
 * A text from the service in a form that may be printed: one line, at most max characters, without the secrets, a user in
 * an address or a query. The same in both sync samples.
 */
export function reasonText(v, secrets = [], max = 200) {
  let s = String(v ?? '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ');
  // Before the text is cut: half a key is a leak too.
  for (const x of secrets.flatMap((k) => [k, encodeURIComponent(k)])) if (x) s = s.replaceAll(x, '[hidden]');
  return s
    .slice(0, 2000)
    .replace(/([\w+.-]+:\/\/)[^\s/?#]*@/g, '$1')
    // An @ that is left is in the query, or ends a password with a / or ? in it: which one cannot be told.
    .replace(/([\w+.-]+:\/\/)\S*@\S*/g, '$1[hidden]')
    .replace(/\?\S+/g, '')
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

/** The task or the issue of a new task that the plugin `linear` already has, or null. */
function takenByPlugin(root, job) {
  let links;
  try {
    links = Object.values(JSON.parse(fs.readFileSync(path.join(root, '.ravenseat', 'linear', 'linear.json'), 'utf8')).links);
  } catch (e) {
    // The plugin is not used, or its file cannot be read: then the ids it gives its tasks are what is known.
    return e?.code !== 'ENOENT' && job.id.startsWith('LIN-') ? job.id : null;
  }
  if (links.some((l) => l?.task === job.id)) return job.id;
  const key = linkedKey(job.title);
  return key && links.some((l) => l?.issue === key) ? key : null;
}

/** The settings from the environment, or { skip } with the reason. Names only in the reason, never a value. */
export function configFrom(env = process.env) {
  const key = String(env?.[ENV_KEY] ?? '').trim();
  if (!key) return { skip: `${NAME}: ${ENV_KEY} is not set, nothing sent` };
  const team = String(env?.[ENV_TEAM] ?? '').trim() || null;
  return { key, team };
}

// ---- the link file, the same in jira-sync.mjs ----

const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (map, id) => (isMap(map) && Object.hasOwn(map, id) && isMap(map[id]) ? map[id] : null);
const pauseFor = (ms) => new Promise((r) => setTimeout(r, ms));
const plural = (n, one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

/** The link file: <root>/.ravenseat/hooks/linear-sync.json. */
export function linkFile(root) {
  return path.join(root, '.ravenseat', 'hooks', `${NAME}.json`);
}

/**
 * The links: { tasks: { <task id>: { issue, issueId, merged?, pushed?, merge?, comment?, push? } }, waiting?: { <task id>:
 * { title, class, merged?, uuid?, since? } } }. merge, comment and push are work not done yet; waiting holds the tasks whose issue
 * is not created yet. A missing file is an empty set, a broken one is null, and one that cannot be read throws.
 */
export function readLinks(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e?.code === 'ENOENT') return { tasks: {} };
    throw e;
  }
  try {
    const o = JSON.parse(text);
    return isMap(o?.tasks) && (o.waiting === undefined || isMap(o.waiting)) ? o : null;
  } catch {
    return null;
  }
}

/** Moves a file. On Windows a rename fails while a reader holds the target (EPERM, EBUSY, EACCES): a few tries. */
async function moveFile(from, to, io = IO) {
  for (let i = 0; ; i++) {
    try {
      await io.rename(from, to);
      return;
    } catch (e) {
      if (i >= RENAME_TRIES - 1 || !['EPERM', 'EBUSY', 'EACCES'].includes(e?.code)) throw e;
      await pauseFor(50 * (i + 1));
    }
  }
}

/**
 * Writes the links atomically: a temp file in the same folder, then a rename over the old one, so a crash mid-write never
 * leaves a half file. The temp file is removed when the write fails.
 * @param {{ mkdirSync: Function, writeFileSync: Function, rename: Function, rmSync: Function }} [io] the file calls (tests)
 */
export async function writeLinks(file, links, io = IO) {
  io.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    io.writeFileSync(tmp, `${JSON.stringify(links, null, 2)}\n`);
    await moveFile(tmp, file, io);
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

const fileTrouble = (e) => new Quiet(`the link file could not be used (${e?.code ?? 'error'})`, { stop: true });

/** Removes a lock older than LOCK_STALE_MS. True when it did, so the caller can try again at once. */
async function dropStale(lock, now) {
  const isOld = (f) => now - fs.statSync(f).mtimeMs > LOCK_STALE_MS;
  try {
    if (!isOld(lock)) return false;
    const aside = `${lock}.${randomUUID()}`;
    await fs.promises.rename(lock, aside);
    // Another run may have taken the lock over between the look and the move: then it gets its lock back.
    const stale = isOld(aside);
    try {
      if (!stale) fs.linkSync(aside, lock);
    } finally {
      fs.rmSync(aside, { force: true });
    }
    return stale;
  } catch {
    return false; // it was released or taken over just now: the caller looks again
  }
}

/** The lock around the link file: a function that releases it, or null when another run held it for too long. */
async function takeLock(lock, ctx) {
  const token = `${process.pid} ${randomUUID()}`;
  const until = ctx.now() + LOCK_WAIT_MS;
  try {
    fs.mkdirSync(path.dirname(lock), { recursive: true });
  } catch (e) {
    throw fileTrouble(e);
  }
  for (;;) {
    try {
      fs.writeFileSync(lock, token, { flag: 'wx' });
      break;
    } catch (e) {
      if (!['EEXIST', 'EPERM', 'EBUSY', 'EACCES'].includes(e?.code)) throw fileTrouble(e);
    }
    if (await dropStale(lock, ctx.now())) continue;
    if (ctx.now() >= until) return null;
    await ctx.sleep(50 + Math.floor(Math.random() * 50));
  }
  return async () => {
    for (let i = 0; i < RENAME_TRIES; i++) {
      try {
        if (fs.readFileSync(lock, 'utf8') === token) fs.rmSync(lock, { force: true });
        return;
      } catch (e) {
        if (e?.code === 'ENOENT') return;
        await pauseFor(20); // a lock that stays is taken over after LOCK_STALE_MS
      }
    }
  };
}

/** The merged issues that no push was commented on yet. */
const unpushed = (links) => Object.entries(links.tasks).filter(([, l]) => l?.merged && !l.pushed);

/** Keeps an event in a file of its own, for the run that gets the lock next. Returns the note. */
async function keepForLater(file, job, ctx) {
  const held = 'another run holds the link file';
  try {
    const kept = { ...job };
    if (job.event === 'after.push') {
      kept.ids = unpushed(readLinks(file) ?? { tasks: {} }).map(([id]) => id);
      if (!kept.ids.length) return `${held}, no merged issue waits for this push`;
    }
    await writeLinks(path.join(path.dirname(file), `${NAME}.later-${ctx.now()}-${randomUUID()}.json`), kept);
  } catch (e) {
    return `${held}, and the event could not be kept for later (${e?.code ?? 'error'})`;
  }
  return `${held}, ${job.id ?? 'the push'} waits for the next event`;
}

/** Puts the events of keepForLater in the links; returns their files, which go when the links are written. */
function takeLater(file, links) {
  const dir = path.dirname(file);
  const taken = [];
  for (const name of fs.readdirSync(dir).filter((f) => f.startsWith(`${NAME}.later-`) && f.endsWith('.json')).sort()) {
    try {
      const job = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      takeIn(links, job, true);
      taken.push(path.join(dir, name));
    } catch {
      // it cannot be read now: it stays for the next event
    }
  }
  return taken;
}

/** What an event asks for: { event, id?, title?, class?, sha, branch? }, or { skip } with the reason. */
function jobOf(e) {
  if (e.event === 'after.push') {
    const sha = shaOf(e.push?.sha);
    return sha ? { event: e.event, sha, branch: clean(e.push?.branch, 100) || 'the base branch' } : { skip: 'no push sha in the payload, nothing sent' };
  }
  const id = clean(e.task?.id, 40);
  if (!id) return { skip: 'no task id in the payload, nothing sent' };
  return { event: e.event, id, title: clean(e.task?.title), class: clean(e.task?.class, 10) || '?', sha: shaOf(e.task?.mergeSha) };
}

/**
 * Puts an event in the links as work to do. Nothing is sent here.
 * @param {boolean} [late] the event is from an earlier run: what a newer one did or asks for stays
 * @returns {string|null} the note when there is nothing to do
 */
function takeIn(links, job, late = false) {
  if (job.event === 'after.push') {
    const open = unpushed(links).filter(([id]) => !late || (Array.isArray(job.ids) && job.ids.includes(id)));
    if (!open.length) return 'no merged issue waits for a push, nothing sent';
    for (const [, link] of open.slice(0, PUSH_MAX)) if (!late || !link.push) link.push = { sha: job.sha, branch: job.branch };
    job.rest = Math.max(0, open.length - PUSH_MAX);
    return null;
  }
  const link = own(links.tasks, job.id);
  if (job.event === 'task.added') {
    if (link) return `${job.id} is already linked to ${link.issue}`;
    if (!own(links.waiting, job.id)) links.waiting = { ...links.waiting, [job.id]: { title: job.title, class: job.class } };
    return null;
  }
  const sha = job.sha ?? 'merged';
  const waits = own(links.waiting, job.id);
  if (link && !(late && link.merged === sha)) link.merge = sha;
  else if (waits) waits.merged = sha;
  else if (!link) return `no linked issue for ${job.id}, nothing sent`;
  return null;
}

/** The tasks with work that is not done, `first` in front. */
function undone(links, first) {
  const ids = [...Object.keys(links.waiting ?? {}), ...Object.keys(links.tasks).filter((id) => links.tasks[id]?.merge || links.tasks[id]?.comment)];
  return ids.includes(first) ? [first, ...ids.filter((id) => id !== first)] : ids;
}

/** A Quiet message is ours; anything else gives its name only (a message could hold the request). */
const reason = (err) => (err instanceof Quiet ? err.message : `the request failed (${err?.name ?? 'error'})`);

/** Counts a refusal by the service. True when the work is given up. */
function givenUp(item, err) {
  if (!(err instanceof Quiet) || err.stop || !err.status) return false;
  item.refused = (item.refused ?? 0) + 1;
  return item.refused >= REFUSED_MAX;
}

/** Does the work of one task and says what was done. False when the service is in trouble: the rest waits. */
async function tryTask(id, links, ctx, said) {
  try {
    await finish(id, links, ctx, said);
    delete links.tasks[id]?.refused;
    return true;
  } catch (err) {
    const waits = own(links.waiting, id);
    if (givenUp(waits ?? links.tasks[id], err)) {
      if (waits) dropWaiting(links, id);
      else for (const k of ['merge', 'comment', 'refused']) delete links.tasks[id][k];
      said.push(`${id} is given up after ${REFUSED_MAX} tries: ${reason(err)}`);
    } else said.push(`${id} waits for the next event: ${reason(err)}`);
    return err instanceof Quiet && !err.stop;
  }
}

function dropWaiting(links, id) {
  delete links.waiting[id];
  if (!Object.keys(links.waiting).length) delete links.waiting;
}

/** Sends the push comments that wait. False when the service is in trouble. */
async function tryPushes(links, ctx, said, rest = 0) {
  const open = Object.values(links.tasks).filter((l) => l?.push);
  const sha = open[0]?.push.sha ?? '';
  let done = 0;
  let trouble = null;
  for (const link of open) {
    try {
      await comment(link, `Pushed ${link.push.sha} to ${link.push.branch}.`, ctx);
      link.pushed = link.push.sha;
      done += 1;
    } catch (err) {
      trouble ??= err;
      if (!(err instanceof Quiet) || err.stop) {
        trouble = err;
        break;
      }
      if (!givenUp(link, err)) continue;
      link.pushed = 'given up';
    }
    delete link.push;
    delete link.refused;
  }
  if (done) said.push(`commented the push ${String(sha).slice(0, 7)} on ${plural(done, 'issue')}${rest ? ` (${rest} on the next push)` : ''}`);
  const left = open.filter((l) => l.push).length;
  if (trouble) said.push(left ? `${plural(left, 'push comment waits', 'push comments wait')} for the next event: ${reason(trouble)}` : `a push comment is given up: ${reason(trouble)}`);
  return !trouble || (trouble instanceof Quiet && !trouble.stop);
}

/** The event's own work first, then what earlier events left. */
async function work(job, links, ctx, said) {
  const idle = takeIn(links, job);
  if (idle) said.push(idle);
  const isPush = job.event === 'after.push';
  if (isPush && !(await tryPushes(links, ctx, said, job.rest))) return;
  for (const id of undone(links, job.id).slice(0, MORE_MAX + 1)) {
    if (id !== job.id && ctx.left() < 2_000) return;
    if (!(await tryTask(id, links, ctx, said))) return;
  }
  if (!isPush && ctx.left() >= 2_000) await tryPushes(links, ctx, said);
}

/** Opens the link file under its lock, does the work and writes the file. Returns the note text. */
async function withLinks(file, job, ctx) {
  const release = await takeLock(`${file}.lock`, ctx);
  if (!release) return keepForLater(file, job, ctx);
  const said = [];
  try {
    let links;
    let damaged = null;
    let saved;
    ctx.save = async () => {
      const text = JSON.stringify(links);
      if (text === saved) return;
      try {
        await writeLinks(file, links);
      } catch (e) {
        throw fileTrouble(e);
      }
      saved = text;
    };
    try {
      links = readLinks(file);
      if (!links) {
        damaged = `${path.basename(file)}.damaged-${ctx.now()}`;
        await moveFile(file, path.join(path.dirname(file), damaged));
        links = { tasks: {} };
      }
      saved = JSON.stringify(links);
      const taken = takeLater(file, links);
      await ctx.save();
      for (const f of taken) fs.rmSync(f, { force: true });
    } catch (e) {
      throw e instanceof Quiet ? e : fileTrouble(e);
    }
    await work(job, links, ctx, said);
    if (damaged) said.push(`the damaged link file is kept as ${damaged}`);
    await ctx.save();
  } catch (err) {
    said.push(reason(err));
  } finally {
    await release();
  }
  return said.join('; ');
}

/** The wait in ms an answer asks for with Retry-After (seconds or a date), or null. */
export function waitOf(res, now) {
  const v = String(res.headers?.get?.('retry-after') ?? '').trim();
  if (/^\d+(\.\d+)?$/.test(v)) return Math.ceil(Number(v) * 1000);
  const at = Date.parse(v);
  return Number.isFinite(at) ? Math.max(0, at - now) : null;
}

/** One run's sender, clock and time limit. pause(err) waits before a second try: false when none is due or it does not fit. */
function contextFor(cfg, { send, now, sleep }) {
  const end = now() + BUDGET_MS;
  const left = () => end - now();
  return {
    cfg,
    send,
    now,
    sleep,
    left,
    /** The options every request gets. */
    limits() {
      if (left() <= 0) throw new Quiet('the time for this run is used up', { stop: true });
      return { redirect: 'error', signal: AbortSignal.timeout(Math.min(TIMEOUT_MS, left())) };
    },
    async pause(err) {
      if (!(err instanceof Quiet) || !(err.status === 429 || err.status >= 500)) return false;
      const ms = err.after ?? RETRY_WAIT_MS;
      if (ms + 1_000 > left()) return false;
      await sleep(ms);
      return true;
    },
  };
}

// ---- Linear ----

/** The failure for an answer. Linear also gives a rate limit and a bad key as HTTP 400 with a code in the body. */
function refusal(res, body, now, key) {
  const errors = Array.isArray(body?.errors) ? body.errors : [];
  const codes = errors.map((x) => x?.extensions?.code);
  const status = codes.includes('RATELIMITED') ? 429 : codes.includes('AUTHENTICATION_ERROR') ? 401 : res.status;
  // Linear's own reason: the text it wrote for a user, else the one for a developer. Never the rest of the body.
  const text = errors.map((x) => [x?.extensions?.userPresentableMessage, x?.message].find((t) => typeof t === 'string' && t.trim())).find(Boolean);
  const said = reasonText(text, [key]);
  let why = said && status < 500 ? `: ${said}` : '';
  if (status === 401) why = `: ${ENV_KEY} is wrong or has expired`;
  if (status === 200) return new Quiet(`Linear answered with an error${why}`, { status });
  return new Quiet(`Linear answered HTTP ${status}${why}`, { status, after: waitOf(res, now), stop: [401, 403, 429].includes(status) || status >= 500 });
}

/** One GraphQL call. Throws Quiet with the HTTP status or "an error" and Linear's reason; never the key or the whole answer. */
async function gqlOnce(ctx, query, variables) {
  const res = await ctx.send(API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: ctx.cfg.key },
    body: JSON.stringify({ query, variables }),
    ...ctx.limits(),
  });
  let body = null;
  try {
    body = await res.json();
  } catch {
    if (res.ok) throw new Quiet('Linear answered something other than JSON', { stop: true });
  }
  if (!res.ok || (Array.isArray(body?.errors) && body.errors.length)) throw refusal(res, body, ctx.now(), ctx.cfg.key);
  return body?.data ?? {};
}

/** A GraphQL call that is tried once more on 429 and 5xx. Not for a create, which is looked up first. */
async function gql(ctx, query, variables = {}) {
  try {
    return await gqlOnce(ctx, query, variables);
  } catch (err) {
    if (!(await ctx.pause(err))) throw err;
    return gqlOnce(ctx, query, variables);
  }
}

const Q_ISSUE = 'query($id: String!) { issue(id: $id) { id identifier } }';
const Q_FIND = (since) => `query($title: String!) { issues(filter: { title: { startsWith: $title }, createdAt: { gte: "${since}" } }, first: 10) { nodes { id identifier title } } }`;
const Q_TEAMS = 'query { teams(first: 2) { nodes { id } } }';
const M_CREATE = 'mutation($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { id identifier } } }';
const Q_DONE = 'query($id: String!) { issue(id: $id) { team { states(filter: { type: { eq: "completed" } }, first: 1) { nodes { id } } } } }';
const M_UPDATE = 'mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }';
const M_COMMENT = 'mutation($input: CommentCreateInput!) { commentCreate(input: $input) { success } }';

const linkOf = (issue, key) => ({ issue: issue.identifier ?? key, issueId: issue.id });

/** The issue an earlier create made: by the id the create gave it, then by a title that starts with the task id. */
async function findIssue(id, w, ctx) {
  try {
    const d = await gql(ctx, Q_ISSUE, { id: w.uuid });
    if (d.issue?.id === w.uuid) return d.issue;
  } catch (err) {
    // Linear answers an unknown id with an error
    if (!(err instanceof Quiet) || err.stop) throw err;
  }
  const since = new Date(w.since - 5 * 60_000).toISOString();
  const nodes = (await gql(ctx, Q_FIND(since), { title: `${id}: ` })).issues?.nodes;
  return (Array.isArray(nodes) ? nodes : []).find((n) => n?.id && String(n.title ?? '').startsWith(`${id}: `)) ?? null;
}

/** Links or creates the issue of a waiting task. Returns { link, how }, or { skip } with the reason. */
async function openIssue(id, w, ctx) {
  const known = linkedKey(w.title);
  if (known) {
    const d = await gql(ctx, Q_ISSUE, { id: known });
    if (!d.issue?.id) throw new Quiet(`Linear has no issue ${known}`, { status: 404 });
    return { link: linkOf(d.issue, known), how: 'linked' };
  }
  let tried = Boolean(w.uuid);
  let teamId = ctx.cfg.team;
  for (let again = false; ; again = true) {
    if (tried) {
      const issue = await findIssue(id, w, ctx);
      if (issue) return { link: linkOf(issue, issue.id), how: 'found' };
    }
    if (!teamId) {
      const nodes = (await gql(ctx, Q_TEAMS)).teams?.nodes ?? [];
      if (nodes.length !== 1) return { skip: `the key sees ${nodes.length === 0 ? 'no team' : 'more than one team'}: set ${ENV_TEAM}, nothing created` };
      teamId = nodes[0].id;
    }
    // The issue gets its id from us, and it is on disk before the request: a create sent twice cannot make two issues.
    w.uuid ??= randomUUID();
    w.since ??= ctx.now();
    await ctx.save();
    try {
      const input = { id: w.uuid, teamId, title: `${id}: ${w.title || id}`.slice(0, 250), description: `Ravenseat task ${id} (class ${w.class}).` };
      const d = await gqlOnce(ctx, M_CREATE, { input });
      const issue = d.issueCreate?.issue;
      if (!d.issueCreate?.success || !issue?.id) throw new Quiet('Linear did not create the issue', { status: 400 });
      return { link: linkOf(issue, issue.id), how: 'created' };
    } catch (err) {
      if (again || !(await ctx.pause(err))) throw err;
      tried = err.status !== 429;
    }
  }
}

async function comment(link, body, ctx) {
  await gql(ctx, M_COMMENT, { input: { issueId: link.issueId, body } });
}

/** Does what a task still needs: its issue, the move to done, the merge comment. Each step that worked is kept. */
async function finish(id, links, ctx, said) {
  const w = own(links.waiting, id);
  if (w) {
    const { link, how, skip } = await openIssue(id, w, ctx);
    if (link) {
      links.tasks[id] = w.merged ? { ...link, merge: w.merged } : link;
      said.push(how === 'linked' ? `linked ${id} to ${link.issue}` : `${how} ${link.issue} for ${id}`);
    } else said.push(skip);
    dropWaiting(links, id);
  }
  const link = own(links.tasks, id);
  const commentOnly = !link?.merge;
  if (link?.merge) {
    const sha = shaOf(link.merge);
    const nodes = (await gql(ctx, Q_DONE, { id: link.issueId })).issue?.team?.states?.nodes ?? [];
    let moved = false;
    if (nodes[0]?.id) moved = Boolean((await gql(ctx, M_UPDATE, { id: link.issueId, input: { stateId: nodes[0].id } })).issueUpdate?.success);
    link.merged = link.merge;
    link.comment = true;
    delete link.merge;
    said.push(`${link.issue} ${moved ? 'moved to done' : `${nodes[0]?.id ? 'was not moved by Linear' : 'has no completed state'}, commented only`}${sha ? ` (${sha.slice(0, 7)})` : ''}`);
  }
  if (link?.comment) {
    const sha = shaOf(link.merged);
    await comment(link, sha ? `Merged in ${sha}.` : 'Merged.', ctx);
    delete link.comment;
    if (commentOnly) said.push(`commented the merge on ${link.issue}`);
  }
}

/**
 * Handles one payload object; returns the note text. Reads and writes the link file only when the key is set.
 * @param {object} e the ravenseat.hook.v1 payload
 * @param {{ env?: object, send?: typeof fetch, root?: string, now?: () => number, sleep?: (ms: number) => Promise<void> }} o
 */
export async function run(e, { env = process.env, send = fetch, root, now = Date.now, sleep = pauseFor } = {}) {
  if (e?.schema !== 'ravenseat.hook.v1') return `${NAME}: not a ravenseat.hook.v1 payload, nothing sent`;
  if (!EVENTS.includes(e.event)) return `${NAME}: runs on ${EVENTS.join(', ')}, not ${clean(e.event, 40)}; nothing sent`;
  const cfg = configFrom(env);
  if ('skip' in cfg) return cfg.skip;
  const job = jobOf(e);
  if ('skip' in job) return `${NAME}: ${job.skip}`;
  const project = root || e.projectRoot || process.cwd();
  const taken = job.event === 'task.added' ? takenByPlugin(project, job) : null;
  if (taken) return `${NAME}: ${taken} belongs to the linear plugin, nothing sent`;
  try {
    return `${NAME}: ${await withLinks(linkFile(project), job, contextFor(cfg, { send, now, sleep }))}`;
  } catch (err) {
    return `${NAME}: ${reason(err)}`;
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
 * @param {{ input: string, env?: object, send?: typeof fetch, root?: string, now?: () => number, sleep?: Function, out?: (line: string) => void }} o
 */
export async function main({ input, out = (l) => process.stdout.write(`${l}\n`), ...o }) {
  let e;
  try {
    e = JSON.parse(input);
  } catch {
    out(JSON.stringify({ note: `${NAME}: stdin was not one JSON object, nothing sent` }));
    return 0;
  }
  out(JSON.stringify({ note: await run(e, o) }));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href)
  process.exitCode = await main({ input: await readInput() });
