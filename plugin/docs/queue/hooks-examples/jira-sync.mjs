// jira-sync 1.3.0: a sample user hook for task.added, after.merge and after.push (ravenseat.hook.v1,
// plugin/docs/queue/user-hooks.md). It keeps one Jira issue per queue task (Jira Cloud REST API v3).
//
// Which queue field goes where:
//   task.added   task.id + task.title  -> summary "<id>: <title>"; task.class -> label "class-<class>" and the description
//                "[ENG-12]" in task.title -> links that existing issue instead of creating one
//   after.merge  task.mergeSha          -> the first transition into the "done" status category, comment "Merged in <sha>"
//   after.push   push.sha + push.branch -> comment "Pushed <sha> to <branch>" on each merged issue not yet commented
//                (after.push needs push.ciWatch on)
// The task-to-issue link is kept in .ravenseat/hooks/jira-sync.json in the project root: issue keys and shas, and the
// title and class of a task whose issue is not created yet. One run at a time uses the file (jira-sync.json.lock).
//
// Use this or the plugin `jira` (issues become tasks), not both. A task the plugin imported gets no issue from here, and
// an issue it has is not linked (.ravenseat/jira/jira.json, only read).
//
// When Jira is down: what could not be done is kept in that file and done at the next event for the queue. A create that
// may have worked is looked up before it is sent again, and never sent again within a minute, since Jira's search can
// lag behind: so there is never a second issue. A 429 or 5xx is tried once more in the same run, after the time Jira asks
// for, when that fits in the 25 s one run may take.
//
// Set in your environment: JIRA_BASE_URL (https://<site>.atlassian.net), JIRA_EMAIL, JIRA_API_TOKEN and JIRA_PROJECT (the
// project key, such as ENG); JIRA_ISSUE_TYPE is optional (default Task). A token with scopes needs another address in
// JIRA_BASE_URL: https://api.atlassian.com/ex/jira/<cloudId> (https://<site>.atlassian.net/_edge/tenant_info shows the
// cloudId). A token lasts at most a year. The token is a secret: keep it out of the
// script and the config. It is only sent in the Authorization header, only to one of these two addresses of Jira Cloud
// (baseUrl; for a Jira of your own, change that function), and never printed or written to a file. With one of the four missing the hook reads and writes nothing, sends nothing and answers one note line. It
// never follows a redirect, stops each request after 10 s and always exits 0: a failure is one note in hooks.log, with
// Jira's own reason when it refused something, and the queue goes on. Plain Node 18+, no imports from Ravenseat: edit it freely.
import { randomUUID } from 'node:crypto';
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
const BUDGET_MS = 25_000; // one run, under the 30 s a hook gets by default
const RETRY_WAIT_MS = 1_000; // before the second try when the service names no time
const LOCK_WAIT_MS = 10_000;
const LOCK_STALE_MS = 60_000; // no run lasts this long, so an older lock was left by one that died
const SEARCH_LAG_MS = 60_000; // a new issue can be missing from the search for a while
const PUSH_MAX = 10;
const MORE_MAX = 5; // tasks from earlier events per run
const REFUSED_MAX = 10; // then work that Jira refuses is given up
const EVENTS = ['task.added', 'after.merge', 'after.push'];

/**
 * A failure whose message is safe to print (it never holds the token, the URL or a whole answer; reasonText). status: the HTTP
 * status; after: the wait the service asks for, in ms; stop: the service or the disk is in trouble, so other work would
 * fail too.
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
  const m = /\[([A-Z][A-Z0-9_]{0,9}-\d{1,9})\]/.exec(String(title ?? ''));
  return m ? m[1] : null;
}

/** The task or the issue of a new task that the plugin `jira` already has, or null. */
function takenByPlugin(root, job) {
  let links;
  try {
    links = Object.values(JSON.parse(fs.readFileSync(path.join(root, '.ravenseat', 'jira', 'jira.json'), 'utf8')).links);
  } catch (e) {
    // The plugin is not used, or its file cannot be read: then the ids it gives its tasks are what is known.
    return e?.code !== 'ENOENT' && job.id.startsWith('JIRA-') ? job.id : null;
  }
  if (links.some((l) => l?.task === job.id)) return job.id;
  const key = linkedKey(job.title);
  return key && links.some((l) => l?.issue === key) ? key : null;
}

/** The address without a slash at the end, or null when it is not one of the two forms of Jira Cloud: the token goes nowhere else. */
export function baseUrl(value) {
  let u;
  try {
    u = new URL(String(value ?? '').trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.port || u.search || u.hash) return null;
  const at = u.pathname.replace(/\/+$/, '');
  const isSite = /^[a-z0-9-]+\.atlassian\.net$/.test(u.hostname) && !at;
  const isApi = u.hostname === 'api.atlassian.com' && /^\/ex\/jira\/[A-Za-z0-9-]{8,64}$/.test(at);
  return isSite || isApi ? `https://${u.hostname}${at}` : null;
}

/** The settings from the environment, or { skip } with the reason. Names only in the reason, never a value. */
export function configFrom(env = process.env) {
  const get = (k) => String(env?.[k] ?? '').trim();
  const missing = [ENV_URL, ENV_EMAIL, ENV_TOKEN, ENV_PROJECT].filter((k) => !get(k));
  if (missing.length) return { skip: `${NAME}: ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not set, nothing sent` };
  const base = baseUrl(get(ENV_URL));
  if (!base) return { skip: `${NAME}: ${ENV_URL} is not https://<site>.atlassian.net or https://api.atlassian.com/ex/jira/<cloudId>, nothing sent` };
  const project = get(ENV_PROJECT);
  if (!/^[A-Z][A-Z0-9_]{1,9}$/.test(project)) return { skip: `${NAME}: ${ENV_PROJECT} is not a project key, nothing sent` };
  const auth = `Basic ${Buffer.from(`${get(ENV_EMAIL)}:${get(ENV_TOKEN)}`).toString('base64')}`;
  return { base, auth, project, type: clean(get(ENV_TYPE), 60) || 'Task' };
}

// ---- the link file, the same in linear-sync.mjs ----

const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (map, id) => (isMap(map) && Object.hasOwn(map, id) && isMap(map[id]) ? map[id] : null);
const pauseFor = (ms) => new Promise((r) => setTimeout(r, ms));
const plural = (n, one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

/** The link file: <root>/.ravenseat/hooks/jira-sync.json. */
export function linkFile(root) {
  return path.join(root, '.ravenseat', 'hooks', `${NAME}.json`);
}

/**
 * The links: { tasks: { <task id>: { issue, merged?, pushed?, merge?, comment?, push? } }, waiting?: { <task id>: { title,
 * class, merged?, tried?, unsure? } } }. merge, comment and push are work not done yet; waiting holds the tasks whose issue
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

/** A Quiet message is ours; anything else gives its name only (a message could hold the URL or the header). */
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

// ---- Jira ----

/** Jira's document format for one paragraph of plain text. */
export function adf(text) {
  return { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] };
}

/**
 * Jira's own reason for a refusal as ": <text>", or '': its messages and the fields it names, never the rest of the body. A
 * refused issue type also names the variable that sets it.
 */
function whyOf(body, cfg) {
  const messages = Array.isArray(body?.errorMessages) ? body.errorMessages : [];
  const fields = isMap(body?.errors) ? Object.entries(body.errors) : [];
  const texts = [...messages, ...fields.map(([k, v]) => (typeof v === 'string' ? `${k}: ${v}` : k))];
  // A gateway in front of Jira gives { message } alone.
  const text = (texts.length ? texts : [body?.message]).filter((t) => typeof t === 'string').join('; ');
  const hint = /\bissue ?type\b/i.test(text) ? ` (${ENV_TYPE} sets the issue type)` : '';
  const both = Buffer.from(cfg.auth.replace(/^Basic /, ''), 'base64').toString();
  const at = both.indexOf(':');
  const why = reasonText(text, [cfg.auth.replace(/^Basic /, ''), both.slice(at + 1), both.slice(0, at)], 200 - hint.length);
  return why ? `: ${why}${hint}` : '';
}

/** One REST call; the JSON answer (null when empty). Throws Quiet with the HTTP status and Jira's reason; never the token or the body. */
async function callOnce(ctx, method, apiPath, body) {
  const res = await ctx.send(`${ctx.cfg.base}/rest/api/3/${apiPath}`, {
    method,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: ctx.cfg.auth },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    ...ctx.limits(),
  });
  const { status } = res;
  if (!res.ok) {
    let why = '';
    if (status === 401) why = `: ${ENV_TOKEN} or ${ENV_EMAIL} is wrong or the token has expired (it lasts at most a year)`;
    else if (status >= 400 && status < 500) why = whyOf(await bodyOf(res), ctx.cfg);
    throw new Quiet(`Jira answered HTTP ${status}${why}`, { status, after: waitOf(res, ctx.now()), stop: [401, 403, 429].includes(status) || status >= 500 });
  }
  return status === 204 ? null : bodyOf(res);
}

/** The JSON of an answer, or null when it is none. */
async function bodyOf(res) {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

/** A REST call that is tried once more on 429 and 5xx. Not for a create, which is looked up first. */
async function call(ctx, method, apiPath, body) {
  try {
    return await callOnce(ctx, method, apiPath, body);
  } catch (err) {
    if (!(await ctx.pause(err))) throw err;
    return callOnce(ctx, method, apiPath, body);
  }
}

const issuePath = (key) => `issue/${encodeURIComponent(key)}`;

/**
 * The key of the issue the last create made, or null: among the issues made in the project since then, the one whose
 * summary starts with the task id. The search is by time, not by text: Jira splits a task id into words.
 */
async function findIssue(id, w, ctx) {
  const minutes = Math.max(0, Math.ceil((ctx.now() - w.tried) / 60_000)) + 5;
  const jql = `project = "${ctx.cfg.project}" AND labels = "ravenseat" AND created >= "-${minutes}m" ORDER BY created ASC`;
  const d = await call(ctx, 'GET', `search/jql?jql=${encodeURIComponent(jql)}&fields=summary&maxResults=100`);
  if (!Array.isArray(d?.issues)) throw new Quiet('Jira gave no search result', { stop: true });
  const hit = d.issues.find((i) => String(i?.fields?.summary ?? '').startsWith(`${id}: `));
  return clean(hit?.key, 30) || null;
}

/** Links or creates the issue of a waiting task. Returns { link, how }. */
async function openIssue(id, w, ctx) {
  const known = linkedKey(w.title);
  if (known) {
    const d = await call(ctx, 'GET', `${issuePath(known)}?fields=summary`);
    return { link: { issue: clean(d?.key, 30) || known }, how: 'linked' };
  }
  const cls = w.class;
  const fields = {
    project: { key: ctx.cfg.project },
    issuetype: { name: ctx.cfg.type },
    summary: `${id}: ${w.title || id}`.slice(0, 250),
    description: adf(`Ravenseat task ${id} (class ${cls}).`),
    labels: ['ravenseat', `class-${cls.replace(/[^A-Za-z0-9_-]/g, '_')}`],
  };
  let look = Boolean(w.tried);
  for (let again = false; ; again = true) {
    if (look) {
      const issue = await findIssue(id, w, ctx);
      if (issue) return { link: { issue }, how: 'found' };
      if (w.unsure && ctx.now() - w.tried < SEARCH_LAG_MS) throw new Quiet('it is not clear yet if Jira created the issue');
    }
    // On disk before the request: whatever happens to this run, the next one looks before it creates.
    w.tried = ctx.now();
    w.unsure = true;
    await ctx.save();
    try {
      const issue = clean((await callOnce(ctx, 'POST', 'issue', { fields }))?.key, 30);
      if (!issue) throw new Quiet('Jira did not say which issue it created');
      return { link: { issue }, how: 'created' };
    } catch (err) {
      // These answers say that Jira did not take the request. After any other failure the issue may be there.
      if (err instanceof Quiet && ((err.status >= 400 && err.status < 500) || err.status === 503)) delete w.unsure;
      if (again || !(await ctx.pause(err))) throw err;
      look = err.status !== 429;
    }
  }
}

async function comment(link, body, ctx) {
  await call(ctx, 'POST', `${issuePath(link.issue)}/comment`, { body: adf(body) });
}

/** Does what a task still needs: its issue, the move to done, the merge comment. Each step that worked is kept. */
async function finish(id, links, ctx, said) {
  const w = own(links.waiting, id);
  if (w) {
    const { link, how } = await openIssue(id, w, ctx);
    links.tasks[id] = w.merged ? { ...link, merge: w.merged } : link;
    dropWaiting(links, id);
    said.push(how === 'linked' ? `linked ${id} to ${link.issue}` : `${how} ${link.issue} for ${id}`);
  }
  const link = own(links.tasks, id);
  const commentOnly = !link?.merge;
  if (link?.merge) {
    const sha = shaOf(link.merge);
    const d = await call(ctx, 'GET', `${issuePath(link.issue)}/transitions`);
    const done = (Array.isArray(d?.transitions) ? d.transitions : []).find((t) => t?.to?.statusCategory?.key === 'done');
    if (done?.id) await call(ctx, 'POST', `${issuePath(link.issue)}/transitions`, { transition: { id: String(done.id) } });
    link.merged = link.merge;
    link.comment = true;
    delete link.merge;
    said.push(`${link.issue} ${done?.id ? 'moved to done' : 'has no transition to done, commented only'}${sha ? ` (${sha.slice(0, 7)})` : ''}`);
  }
  if (link?.comment) {
    const sha = shaOf(link.merged);
    await comment(link, sha ? `Merged in ${sha}.` : 'Merged.', ctx);
    delete link.comment;
    if (commentOnly) said.push(`commented the merge on ${link.issue}`);
  }
}

/**
 * Handles one payload object; returns the note text. Reads and writes the link file only when the settings are set.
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
  if (taken) return `${NAME}: ${taken} belongs to the jira plugin, nothing sent`;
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
