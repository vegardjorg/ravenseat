// Part of the plugin linear (index.mjs), used only with LINEAR_CREATE=on: one Linear issue for each new task. Built like
// jira/tasks.mjs. The issue gets the task's id, title and class, and then follows the task as an imported one does.
//
// NEVER A SECOND ISSUE. A task waits in `make` of the link file until its issue is in `links`. The issue gets its id from here,
// and that is on disk before the request: a create that may have worked is looked up before it is sent again. What the older
// sample linear-sync made is taken over from its file, which is only read. While that one is still on, nothing is made here.
import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { ENV_TEAM, NAME, Quiet, TRIES, clean, gql, readJson, reason, taskOf } from './index.mjs';

const SYNC = 'linear-sync.mjs';
const CREATE_MAX = 10; // issues per run
const UUID = /^[0-9a-f-]{36}$/i;

const Q_ISSUE = 'query($id: String!) { issue(id: $id) { id identifier } }';
const Q_TEAMS = 'query { teams(first: 2) { nodes { id } } }';
const M_CREATE = 'mutation($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { id identifier } } }';
const M_COMMENT = 'mutation($input: CommentCreateInput!) { commentCreate(input: $input) { success } }';

/** Does the project's config still run linear-sync? Throws when that cannot be read. root: the project's folder. */
export function syncIsOn(root, env) {
  const places = env.QUEUE_CONFIG ? [env.QUEUE_CONFIG] : ['queue.config.json', '.ravenseat/queue.config.json'];
  const none = {};
  for (const place of places) {
    const cfg = readJson(path.resolve(root, place), none, () => true);
    if (!cfg) throw new Quiet(`${path.basename(place)} is damaged, so it is not known if linear-sync is on: no issue is made`);
    if (cfg === none) continue;
    const words = Object.values(cfg.hooks ?? {}).flat().flatMap((e) => e?.cmd ?? []);
    return words.some((w) => String(w).split(/[\\/]/).at(-1) === SYNC);
  }
  return false;
}

/** Notes the new tasks of a batch as work to do. True when there is one. */
export function noteNew(data, events) {
  const linked = new Set(Object.values(data.links).map((l) => l.task));
  const fresh = events.filter((e) => e?.name === 'task.created' && typeof e.task === 'string' && e.data?.added_by !== `hook:${NAME}` && !linked.has(e.task) && !data.make?.[e.task]);
  for (const e of fresh) (data.make ??= {})[e.task] = { title: clean(e.data?.title), class: clean(e.data?.class, 10) || '?' };
  return fresh.length > 0;
}

/**
 * Takes over the links and the waiting tasks of linear-sync. sync: its file. An issue it moved to done is left as it is.
 * `sync` on a waiting task: it comes again from the file if it is deleted here.
 */
export function adopt(data, sync) {
  const tasks = new Set(Object.values(data.links).map((l) => l.task));
  for (const [id, l] of Object.entries(sync.tasks)) {
    delete data.make?.[id];
    if (UUID.test(l?.issueId ?? '') && !l.merged && !tasks.has(id)) data.links[l.issueId] ??= { issue: clean(l.issue, 30), task: id, made: 'named', check: true };
  }
  for (const [id, w] of Object.entries(sync.waiting ?? {})) {
    if (tasks.has(id) || sync.tasks[id] || data.make?.[id]?.sync) continue;
    (data.make ??= {})[id] = { title: clean(w?.title), class: clean(w?.class, 10) || '?', ...(UUID.test(w?.uuid ?? '') ? { uuid: w.uuid } : {}), sync: true };
  }
}

/** Was the task made from an issue in Linear, by its label or on the Issues page? */
const isFromIssue = (task) => task.added_by === `hook:${NAME}` || /^(?:Linear issue |Issue linear:)/.test(String(task.source ?? ''));

/** The issue with an id or a key such as ENG-12, or null. Linear answers one it does not have with an error. */
async function issueOf(id, ctx) {
  try {
    const { issue } = await gql(ctx, Q_ISSUE, { id });
    return issue?.id ? issue : null;
  } catch (e) {
    if (!(e instanceof Quiet) || e.stop) throw e;
    return null;
  }
}

/** The team new issues go to: the one that is set, or the only one the key sees. */
async function teamOf(ctx) {
  if (ctx.team) return ctx.team;
  const nodes = (await gql(ctx, Q_TEAMS, {})).teams?.nodes ?? [];
  if (nodes.length !== 1) throw new Quiet(`the key sees ${nodes.length ? 'more than one team' : 'no team'}, so set ${ENV_TEAM}`);
  return nodes[0].id;
}

/** Makes or links the issue of one waiting task, or drops the task when it is to have none. */
async function makeOne(id, w, ctx) {
  const { data } = ctx;
  const drop = () => {
    if (w.sync) data.make[id] = { sync: true, off: true };
    else delete data.make[id];
  };
  const link = (issue, made) => {
    // One issue, one task: the issue a title names can be another task's already.
    if (data.links[issue.id]) return drop();
    data.links[issue.id] = { issue: clean(issue.identifier, 30), task: id, made, check: true };
    delete data.make[id];
  };
  const task = await taskOf(id, ctx);
  if (!task || isFromIssue(task)) return drop();
  const there = w.uuid ? await issueOf(w.uuid, ctx) : null;
  if (there) return link(there, 'new');
  if (task.status === 'cancelled') return drop();
  const key = /\[([A-Z][A-Z0-9]{0,9}-\d{1,9})\]/.exec(w.title)?.[1];
  const named = key ? await issueOf(key, ctx) : null; // none: a title can also have "[UTF-8]" in it
  if (named) return link(named, 'named');
  const teamId = await teamOf(ctx);
  w.uuid ??= randomUUID();
  await ctx.save();
  // The description is how fromSync knows the issue.
  const input = { id: w.uuid, teamId, title: clean(`${id}: ${w.title || id}`, 250), description: `Ravenseat task ${id} (class ${w.class}).` };
  const made = (await gql(ctx, M_CREATE, { input })).issueCreate;
  if (!made?.success || !made.issue?.id) throw new Quiet('Linear did not make the issue');
  link(made.issue, 'new');
}

/**
 * Makes the issues that wait. A failure is a line for the user, once per task and cause, and never a failed look: the import
 * goes on. After TRIES refusals a task is tried once an hour. all: this is that look.
 */
export async function makeIssues(ctx, all) {
  const fails = ([, w]) => w.fails ?? 0;
  // Those that failed most come last, so one that always fails never keeps the others from their turn.
  const due = Object.entries(ctx.data.make ?? {}).filter(([, w]) => !w.off && (all || (w.refused ?? 0) < TRIES)).sort((a, b) => fails(a) - fails(b));
  for (const [id, w] of due.slice(0, CREATE_MAX)) {
    if (ctx.left() <= 0) break;
    try {
      await makeOne(id, w, ctx);
      await ctx.save();
    } catch (e) {
      if (e?.wait) break;
      if (w.why !== reason(e)) ctx.tell(`${id} has no issue yet: ${reason(e)}. It is tried again at the next looks`);
      w.why = reason(e);
      w.fails = (w.fails ?? 0) + 1;
      if (!e?.stop) w.refused = (w.refused ?? 0) + 1;
      if (e?.stop) break;
    }
  }
}

/** Comments the merge on the issue of a task. Sent once: a comment that may have come through is not sent again. */
export async function commentMerge(id, link, ctx) {
  const { commit } = link;
  delete link.commit;
  await ctx.save();
  try {
    await gql(ctx, M_COMMENT, { input: { issueId: id, body: `Merged in ${commit}.` } });
  } catch (e) {
    ctx.tell(`${link.issue} did not get the comment about its merge: ${reason(e)}`);
  }
}
