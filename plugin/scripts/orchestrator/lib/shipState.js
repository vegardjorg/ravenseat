// =============================================================
// shipState.js: one feature in a push, and how far a finished task has come (FLOW-SHIP-1).
//
// Why: a developer thinks "ship the login feature", but a push sends everything on the base branch. `push-check
// --feature <name>` says whether the feature is done, what is still open in it and what else goes along. It is
// information only: no verdict and no exit code reads it, and nothing here publishes one feature alone.
//
// deliveryOf is the other half: merged here, on GitHub, CI passed. Each step is said only when git finds the merge commit
// in the commit that proves it (merge-base --is-ancestor): the remote base as last fetched, or a commit with a recorded
// green CI run. A failing git, a missing remote and a squashed or rebased remote are "not known", never a yes. Ravenseat does
// not follow deployment, so "published" is always not known. No network call and no task status of its own.
//
// Used by: push-check.mjs, queue-board/api/tasks.mjs (the side panel's Delivery row), `ravenseat info` (logic/monitor.js
// infoView). Tested in lib/__tests__/shipState.test.ts.
// =============================================================
'use strict';

const PB = require('./pushBatch.js');

const text = (v) => (typeof v === 'string' ? v.trim() : '');
const same = (a, b) => text(a).toLowerCase() === text(b).toLowerCase();
const short = (sha) => String(sha).slice(0, 7);

// ---- One feature in a push ----

/** Every feature (or project, for tasks without one) as groupMerged names it, with all its tasks. */
function featureGroups(tasks) {
  const byId = new Map((tasks ?? []).map((o) => [String(o?.id), o]));
  return PB.groupMerged([...byId.keys()], tasks)
    .map((g) => ({ group: g.group, tasks: g.tasks.map((id) => byId.get(id)) }))
    .filter((g) => g.tasks.some((o) => text(o?.feature) || text(o?.project)));
}

/** The names `--feature` takes, sorted. */
const featureNames = (tasks) => [...new Set(featureGroups(tasks).map((g) => g.group))].sort((a, b) => a.localeCompare(b));

/**
 * The answer for one feature, or null when no task has it. The name is matched without case, against the listed name or
 * the feature itself (then in every project that has it). `merged` = the task ids a push sends (pushBatch.js summarize),
 * null when there is nothing to compare with. A task that is still open is open also when a part of it is in the push.
 * @param {{ name: string, tasks: object[], merged?: string[]|null, outside?: number, orchestrator?: number }} x
 */
function featureShip({ name, tasks, merged = null, outside = 0, orchestrator = 0 }) {
  if (!text(name)) return null;
  const groups = featureGroups(tasks);
  const listed = groups.filter((g) => same(g.group, name));
  const hits = listed.length ? listed : groups.filter((g) => same(g.tasks[0]?.feature, name));
  if (!hits.length) return null;
  const own = hits.flatMap((g) => g.tasks);
  const ids = new Set(own.map((o) => String(o.id)));
  const sent = new Set(merged ?? []);
  const open = own.filter((o) => PB.OPEN_STATES.has(o.status));
  const finished = own.filter((o) => o.status === 'done').length;
  return {
    name: listed.length ? hits[0].group : text(hits[0].tasks[0].feature),
    done: finished > 0 && open.length === 0,
    tasks_done: finished,
    open: open.map((o) => ({ id: o.id, status: o.status, partly_in_push: sent.has(o.id) })),
    proposed: own.filter((o) => o.status === 'proposed').map((o) => o.id),
    in_push: (merged ?? []).filter((id) => ids.has(id)),
    along: merged && {
      groups: PB.groupMerged(merged.filter((id) => !ids.has(id)), tasks).map((g) => ({ group: g.group, count: g.tasks.length })),
      outside,
      orchestrator,
    },
  };
}

/** featureShip as push-check's lines. */
function featureLines(f, base = 'main') {
  const total = f.tasks_done + f.open.length;
  const state = f.open.length
    ? `not done, ${f.open.length} of ${total} task(s) still open: ${f.open.map((o) => `${o.id} (${o.status}${o.partly_in_push ? ', a part is in this push' : ''})`).join(', ')}.`
    : f.done
      ? `done, all ${total} task(s) are finished.`
      : 'nothing finished yet.';
  const proposed = f.proposed.length ? ` ${f.proposed.length} proposed task(s) wait for approval and are not counted.` : '';
  const out = [`Feature ${f.name}: ${state}${proposed}`];
  if (!f.along) return [...out, `  The first push sends everything on ${base}, never one feature alone.`];
  const along = [
    ...f.along.groups.map((g) => `${g.group} ${g.count} task(s)`),
    ...(f.along.outside ? [`${f.along.outside} commit(s) not from the queue`] : []),
    ...(f.along.orchestrator ? [`${f.along.orchestrator} commit(s) by the orchestrator`] : []),
  ];
  return [
    ...out,
    f.in_push.length ? `  In this push: ${f.in_push.join(', ')}` : '  None of its tasks is in this push.',
    along.length ? `  Goes along: ${along.join(', ')}. A push sends everything on ${base}, never one feature alone.` : '  Nothing else goes along.',
  ];
}

// ---- How far a task has come ----

const SHA = /^[0-9a-f]{7,64}$/i;
/** At most this many green runs are held against a merge commit, the newest first (one git call each). */
const GREEN_MAX = 20;

/**
 * The commits with a recorded green CI run, newest first: the CI file (lib/baseHealth.js readCiState) and the time log's
 * ciWatch rows. The newest green or red per commit counts; a timeout, an infrastructure failure or no run says nothing.
 * A CI proof read before a push (push.ciProof) is not counted: the board's cached rows do not hold its commit.
 * `from` (ms, the merge) leaves out the runs recorded before it: they cannot hold the merge, and each costs a git call.
 * @param {{ ciState?: object|null, rows?: object[], from?: number|null }} x
 */
function greenCommits({ ciState = null, rows = [], from = null }) {
  const seen = [
    ...[ciState?.current, ...(ciState?.history ?? [])].map((e) => ({ sha: e?.sha, green: e?.status === 'green', red: e?.status === 'red', time: e?.at })),
    ...rows.filter((r) => r?.event === 'ciWatch').map((r) => ({ sha: r.sha, green: r.verdict === 'green', red: r.verdict === 'check' || r.verdict === 'red', time: r.time })),
  ].filter((e) => SHA.test(String(e.sha ?? '')) && (e.green || e.red) && Number.isFinite(Date.parse(e.time ?? '')));
  const newest = new Map();
  for (const e of seen.sort((a, b) => new Date(b.time) - new Date(a.time))) if (!newest.has(e.sha)) newest.set(e.sha, e);
  const early = (e) => {
    const at = Date.parse(e.time);
    return Number.isFinite(from) && Number.isFinite(at) && at < from;
  };
  return [...newest.values()].filter((e) => e.green && !early(e)).map((e) => e.sha).slice(0, GREEN_MAX);
}

/** When the task was merged (ms), or null when it has no such time. */
function mergedAt(task) {
  const at = Date.parse(task?.t_merge ?? task?.done ?? '');
  return Number.isFinite(at) ? at : null;
}

/**
 * How far a finished task has come, or null for a task that is not done or has no merge commit.
 * github: 'yes' = the merge commit is in the remote base as last fetched; 'no' = that base is an ancestor of the merge
 * commit, so it is older than the merge; 'unknown' = anything else (no remote, never fetched, a rewritten remote, a failing
 * git). That it is an ancestor of the base here is not enough: after a squash merge on GitHub and `sync` it is, and has the work.
 * ci: a commit with a green run that contains the merge commit, or null.
 * @param {object} task
 * @param {{ git: (args: string[]) => string|null, base: string, remote?: string|null, greens?: string[] }} o
 */
function deliveryOf(task, { git, base, remote = null, greens = [] }) {
  const sha = task?.merge_commit;
  if (task?.status !== 'done' || !SHA.test(String(sha ?? ''))) return null;
  const within = (a, b) => typeof git(['merge-base', '--is-ancestor', a, b]) === 'string';
  const here = `refs/heads/${base}`;
  const there = remote ? `refs/remotes/${remote}/${base}` : null;
  const merged = within(sha, here);
  const github = there && within(sha, there) ? 'yes' : there && merged && within(there, sha) ? 'no' : 'unknown';
  return { sha, base, remote, merged, github, ci: greens.find((green) => within(sha, green)) ?? null, published: 'unknown' };
}

/** deliveryOf in one line. */
function deliveryText(s) {
  return [
    s.merged ? `merged here (${short(s.sha)})` : `the merge commit ${short(s.sha)} is not found in ${s.base} here`,
    s.github === 'yes'
      ? `on GitHub (in ${s.remote}/${s.base} as last fetched)`
      : s.github === 'no'
        ? `not on GitHub yet (${s.remote}/${s.base} as last fetched)`
        : 'GitHub not known',
    s.ci ? `CI passed (run on ${short(s.ci)})` : 'CI not known',
    'published: not known',
  ].join(', ');
}

/** The time log's ciWatch rows from the merge on; none when the log cannot be read. */
function ciRowsOf(timeLog, task) {
  try {
    const { parseJson } = require('./stateFile.js');
    return require('./timeLogArchive.js')
      .readText(timeLog, { from: mergedAt(task) })
      .split('\n')
      .filter((l) => l.includes('"ciWatch"'))
      .flatMap((l) => {
        try {
          return [parseJson(l)];
        } catch {
          return []; // error-ignored: a broken row proves nothing
        }
      });
  } catch {
    return []; // error-ignored: no log is no proof, and the line says "CI not known"
  }
}

/**
 * The delivery line for one task from the project's files, or null. Reads git and the CI records only for a finished
 * task; never throws. `rows` (a function) replaces the read of `timeLog`: the board has the rows in its cache.
 * @param {object} task
 * @param {{ folder: string, timeLog?: string, rows?: () => object[], root?: string, base?: string, remote?: string }} o
 */
function deliveryNow(task, { folder, timeLog, rows = null, root, base, remote }) {
  try {
    if (task?.status !== 'done' || !task.merge_commit) return null;
    const cfg = require('./queueConfig.js').config();
    const git = require('./queueGit.js').makeGit(root ?? process.env.QUEUE_GIT ?? cfg.root);
    const greens = greenCommits({ ciState: require('./baseHealth.js').readCiState(folder), rows: (rows ? rows() : ciRowsOf(timeLog, task)) ?? [], from: mergedAt(task) });
    const state = deliveryOf(task, { git, base: base ?? cfg.baseBranch, remote: remote ?? cfg.remote, greens });
    return state && deliveryText(state);
  } catch {
    return null; // error-ignored: one line for the reader; without it the view is as before
  }
}

module.exports = { featureNames, featureShip, featureLines, greenCommits, mergedAt, deliveryOf, deliveryText, deliveryNow };
