// Part of the plugin jira (index.mjs), used only with JIRA_CREATE=on: one Jira issue for each new task. Built like
// linear/tasks.mjs. The issue gets the task's id, title and class, and then follows the task as an imported one does.
//
// NEVER A SECOND ISSUE. A task waits in `make` of the link file until its issue is in `links`, and what was sent is on disk
// before the request: a create that may have worked is looked up before it is sent again. What the older sample jira-sync
// made is taken over from its file, which is only read. While that one is still on, nothing is made here (syncIsOn).
import path from 'node:path';

import { KEY, NAME, Quiet, TRIES, callOr, clean, readJson, readPages, reason, taskOf } from './index.mjs';

const SYNC = 'jira-sync.mjs';
const CREATE_MAX = 10; // issues per run
const SEARCH_LAG_MS = 60_000; // a new issue can be missing from the search for a while

/** Does the project's config still run jira-sync? Throws when that cannot be read. root: the project's folder. */
export function syncIsOn(root, env) {
  const places = env.QUEUE_CONFIG ? [env.QUEUE_CONFIG] : ['queue.config.json', '.ravenseat/queue.config.json'];
  const none = {};
  for (const place of places) {
    const cfg = readJson(path.resolve(root, place), none, () => true);
    if (!cfg) throw new Quiet(`${path.basename(place)} is damaged, so it is not known if jira-sync is on: no issue is made`);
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
 * Takes over the links and the waiting tasks of jira-sync. sync: its file. An issue it moved to done is left as it is. It kept
 * no issue number, so such a link stands under its key. `sync` on a waiting task: it comes again from the file if it is deleted here.
 */
export function adopt(data, sync) {
  const links = Object.values(data.links);
  const [tasks, issues] = [new Set(links.map((l) => l.task)), new Set(links.map((l) => l.issue))];
  for (const [id, l] of Object.entries(sync.tasks)) {
    delete data.make?.[id];
    if (KEY.test(l?.issue ?? '') && !l.merged && !tasks.has(id) && !issues.has(l.issue)) data.links[l.issue] = { issue: l.issue, task: id, made: 'named', check: true };
  }
  for (const [id, w] of Object.entries(sync.waiting ?? {})) {
    if (tasks.has(id) || sync.tasks[id] || data.make?.[id]?.sync) continue;
    (data.make ??= {})[id] = { title: clean(w?.title), class: clean(w?.class, 10) || '?', ...(Number.isFinite(w?.tried) ? { tried: w.tried, unsure: true } : {}), sync: true };
  }
}

/** Was the task made from an issue in Jira, by its label or on the Issues page? */
const isFromIssue = (task) => task.added_by === `hook:${NAME}` || /^(?:Jira issue |Issue jira:)/.test(String(task.source ?? ''));

/** Jira's document format for one line of text. */
const documentOf = (text) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });

/** The issue an earlier create made, or undefined. By time and label: Jira's text search splits a task id into words. */
async function findIssue(id, w, ctx) {
  const minutes = Math.max(0, Math.ceil((ctx.now() - w.tried) / 60_000)) + 5;
  const nodes = await readPages(ctx, `project = "${ctx.cfg.project}" AND labels = "ravenseat" AND created >= "-${minutes}m" ORDER BY created ASC`, 'summary');
  return nodes.find((n) => String(n?.fields?.summary ?? '').startsWith(`${id}: `));
}

/** The issue a title names as "[ENG-12]", or null when it names none or Jira does not have it, as with "[UTF-8]". */
async function namedIssue(title, ctx) {
  const key = /\[([A-Z][A-Z0-9_]{1,9}-\d{1,9})\]/.exec(title)?.[1];
  if (!key) return null;
  try {
    return await callOr(ctx, {}, 'GET', `issue/${key}?fields=status`);
  } catch (e) {
    if (e?.status === 404) return null;
    throw e;
  }
}

/** Makes or links the issue of one waiting task, or drops the task when it is to have none. */
async function makeOne(id, w, ctx) {
  const { data } = ctx;
  const drop = () => {
    if (w.sync) data.make[id] = { sync: true, off: true };
    else delete data.make[id];
  };
  const link = (issue, made) => {
    if (!/^\d{1,19}$/.test(issue?.id ?? '') || !KEY.test(issue.key ?? '')) throw new Quiet('Jira did not say which issue it is');
    // One issue, one task: the issue a title names can be another task's already.
    if (data.links[issue.id] || data.links[issue.key]) return drop();
    data.links[issue.id] = { issue: issue.key, task: id, made, check: true };
    delete data.make[id];
  };
  const task = await taskOf(id, ctx);
  if (!task || isFromIssue(task)) return drop();
  if (w.tried) {
    const there = await findIssue(id, w, ctx);
    if (there) return link(there, 'new');
    if (w.unsure && ctx.now() - w.tried < SEARCH_LAG_MS) return;
  }
  if (task.status === 'cancelled') return drop();
  const named = await namedIssue(w.title, ctx);
  if (named) return link(named, 'named');
  const fields = {
    project: { key: ctx.cfg.project },
    issuetype: { name: ctx.cfg.type },
    summary: clean(`${id}: ${w.title || id}`, 250),
    description: documentOf(`Ravenseat task ${id} (class ${w.class}).`),
    labels: ['ravenseat', `class-${w.class.replace(/[^A-Za-z0-9_-]/g, '_')}`], // how madeBySync knows it
  };
  Object.assign(w, { tried: ctx.now(), unsure: true });
  await ctx.save();
  let made;
  try {
    made = await callOr(ctx, { 400: 'check JIRA_ISSUE_TYPE, and which fields the project asks for' }, 'POST', 'issue', { fields });
  } catch (e) {
    // These answers say that Jira did not take it. After any other failure the issue may be there.
    if ((e?.status >= 400 && e.status < 500) || e?.status === 503) delete w.unsure;
    throw e;
  }
  link(made, 'new');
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
      if (!e?.stop || e.status === 403) w.refused = (w.refused ?? 0) + 1;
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
    await callOr(ctx, {}, 'POST', `issue/${id}/comment`, { body: documentOf(`Merged in ${commit}.`) });
  } catch (e) {
    ctx.tell(`${link.issue} did not get the comment about its merge: ${reason(e)}`);
  }
}
