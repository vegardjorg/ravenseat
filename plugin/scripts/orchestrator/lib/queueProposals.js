// =============================================================
// queueProposals.js: auto-accept of agent proposals by the owner's rules (Linear's triage auto-apply style). Default OFF.
//
// An agent (track, reviewer, investigation agent) adds tasks as `proposed` (queueLogic.statusAtAdd); normally the
// orchestrator or the owner approves them (`queue.mjs approve`). With the rules on, a proposal that fits them is approved
// by the queue itself through the SAME approve path (queueLogic.approve: proposed -> waiting, the field `approved`), gets a
// remark, and lands in the log `auto_accepted` in queue.json, so the owner can see it and undo it.
//
// The rules: config().proposals.autoAccept (queueConfig.js STANDARD) with queue.json `proposals.autoAccept` on top (the
// queue wins field by field; `queue.mjs proposals auto` and the board's gear write it):
//   { enabled: false, classes: ["K"], maxEstimateMin: 60, maxValue: null }
//   classes = the classes that may be accepted (only K and U can be listed), maxEstimateMin = at most this estimate
//   (queueLogic.estimate: content_min x class weight; null = no cap), maxValue = at most this value (null = no cap).
// The HARD rules no setting can override (autoAcceptDecision checks them first):
//   - never class D or D+ (database and security work always gets a human look),
//   - never a task with `waiting_on` (it waits on an owner question),
//   - never a task with `done_when` (a shell command the orchestrator runs; lib/doneCheck.js),
//   - never a task with a legal or owner label (LEGAL_LABELS), or linked to a plan entry with open legal points,
//   - never a task that owns a protected path (config().protectedPaths, the merge guard's list): owning one is what lets
//     a track change hooks, settings or the orchestrator scripts without the merge guard stopping it,
//   - never a task whose auto-accept the owner has undone before,
//   - never a proposal from the inspection queue (added_by "inspection agent"; lib/inspection.js): the owner decides whether
//     a repeated failure is worth a guard,
//   - never an imported GitHub issue (added_by "issue import agent"; lib/githubIssues.js): issue text is anyone's; nor a
//     proposal under an imported plan, split from such a task or linked to an issue, or whose plan cannot be read (originOf),
//   - never what a plugin added (added_by "hook:<plugin>"): its text can come from outside too,
//   - never what a message in a chat added (added_by "owner in chat (...)"; lib/pluginInbox.js),
//   - never a pack or a host task that holds one of these five, at any depth (merged_from).
// Applied by `queue.mjs add` (the new proposals) and `queue.mjs orchestrator pulse` (older ones). Pure functions without I/O;
// tested in lib/__tests__/queueProposals.test.ts.
// =============================================================

const L = require('./queueLogic.js');
const G = require('./mergeGuard.js');

/** The default rules (the same as config().proposals.autoAccept in queueConfig.js STANDARD). */
const DEFAULT_RULES = Object.freeze({ enabled: false, classes: ['K'], maxEstimateMin: 60, maxValue: null });
/** The classes a rule may list. D and D+ are never auto-accepted (a hard rule). */
const ALLOWED_CLASSES = ['K', 'U'];
/** Labels that always need the owner (also anything starting with "legal" or "owner"). */
const LEGAL_LABELS = ['legal', 'lawyer', 'owner', 'owner-task', 'owner-decision', 'privacy', 'dpia'];
/** The log keeps the last this many entries. */
const LOG_CAP = 200;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The rules in force: the config's default with the queue's own on top (field by field). */
function rulesFor(configRules, queue) {
  const own = isObject(queue?.proposals?.autoAccept) ? queue.proposals.autoAccept : {};
  const base = isObject(configRules) ? configRules : {};
  const r = { ...DEFAULT_RULES, ...base, ...own };
  return {
    enabled: r.enabled === true,
    classes: Array.isArray(r.classes) ? r.classes.filter((k) => ALLOWED_CLASSES.includes(k)) : [],
    maxEstimateMin: r.maxEstimateMin == null ? null : Number(r.maxEstimateMin),
    maxValue: r.maxValue == null ? null : Number(r.maxValue),
  };
}

/**
 * Validates a change to the rules (from the CLI or the board). Returns the errors (empty = valid); only the fields
 * present are checked.
 */
function rulesError(change) {
  const error = [];
  if (!isObject(change)) return ['the rules must be an object'];
  for (const k of Object.keys(change))
    if (!['enabled', 'classes', 'maxEstimateMin', 'maxValue'].includes(k)) error.push(`unknown field ${k}`);
  if ('enabled' in change && typeof change.enabled !== 'boolean') error.push('enabled must be true or false');
  if ('classes' in change) {
    if (!Array.isArray(change.classes)) error.push('classes must be a list');
    else
      for (const k of change.classes)
        if (!ALLOWED_CLASSES.includes(k))
          error.push(
            k === 'D' || k === 'D+'
              ? `class ${k} is never auto-accepted (a hard rule)`
              : `unknown class ${k} (allowed: ${ALLOWED_CLASSES.join(', ')})`,
          );
  }
  for (const [k, max] of [
    ['maxEstimateMin', 100_000],
    ['maxValue', 10],
  ])
    if (k in change && change[k] !== null) {
      const n = change[k];
      if (!Number.isInteger(n) || n < 1 || n > max) error.push(`${k} must be a whole number 1-${max} or null`);
    }
  return error;
}

/** Does one owned path cover (or equal) a protected path? A folder owner covers protected paths under it. */
function ownsProtected(task, protectedPaths) {
  const norm = (p) => String(p ?? '').trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '');
  const list = (protectedPaths ?? []).map(norm).filter(Boolean);
  for (const raw of [...(task?.owned_files ?? []), ...(task?.shared_patch ?? [])]) {
    const p = norm(raw);
    if (!p) continue;
    if (G.isProtected(p, list)) return p;
    if (list.length > 0 && G.isMigrationPath(p)) return p;
    // A folder owned as a whole ("plugin/") covers the protected folders and files inside it ("plugin/hooks/").
    if (p.endsWith('/') && list.some((b) => b.includes('/') && b.startsWith(p))) return p;
  }
  return null;
}

/**
 * The protected path the task's title or mission names without the task owning it, or null. Such a task costs a round
 * for nothing: the agent should refuse the file (the mission template) or, if it changes it, the merge guard stops it.
 * Only literal entries are looked for: a glob says nothing about what a sentence means.
 */
function missionNamesProtected(task, protectedPaths) {
  const said = `${task?.title ?? ''}\n${task?.mission ?? ''}`.replace(/\\/g, '/').toLowerCase();
  for (const raw of protectedPaths ?? []) {
    const entry = String(raw ?? '').trim().replace(/^(\*\*\/|\.\/)+/, '');
    if (!entry || /[*?]/.test(entry)) continue;
    const at = said.indexOf(entry.toLowerCase());
    if (at < 0) continue;
    // A path of its own, not the end of another name (my.claude/, x.github/).
    if (at > 0 && /[\w./-]/.test(said[at - 1])) continue;
    if (!ownsProtected(task, [raw])) return entry;
  }
  return null;
}

/**
 * Why the owner must accept this task himself when its text can come from outside the queue, or null. ctx: see autoAcceptDecision.
 */
function fromOutside(task, { tasks, plans }) {
  const by = String(task.added_by ?? '');
  // An imported GitHub issue (GH-1, added_by "issue import agent", lib/githubIssues.js): its title is written by anyone
  // who can open an issue, so only the owner accepts it.
  if (/^issue import\b/i.test(by)) return 'an imported GitHub issue: its text comes from the issue tracker, so the owner accepts it';
  // What a plugin adds (added_by "hook:<plugin>", lib/pluginActions.js) can come from outside the queue too: a Linear
  // issue, a chat.
  if (/^hook:/i.test(by)) return 'a proposal from a plugin: its text can come from outside, so the owner accepts it';
  // What a message adds (added_by "owner in chat (<service>, message <id>)", lib/pluginInbox.js whoText): the chat was told that it is a proposal.
  if (/^owner in chat\b/i.test(by)) return 'a proposal from a chat: the owner accepts it';
  // By its link, its plan and the task it was split from. What is packed into it is looked at one by one (holdsOwnerOnly).
  const from = require('./githubIssues.js').originOf({ ...task, merged_from: [] }, tasks ?? [], plans);
  if (from === 'issue') return 'a proposal from an imported issue (its link, its plan or the task it was split from): the owner accepts it';
  if (from === 'unknown') return 'a proposal whose plan, or the task it was split from, cannot be read, so it may be from an issue: the owner accepts it';
  return null;
}

/** Why only the owner accepts this task, by its own id and where it came from, or null. */
function ownerOnly(task, ctx) {
  if (ctx.undone?.has(task.id)) return 'the owner undid an earlier auto-accept';
  // The inspection queue (lib/inspection.js) asks the owner whether a repeated failure is worth a guard: a yes by a rule
  // would build guards nobody chose.
  // added_by "inspection agent" (an agent label, so `add` makes it proposed); the label "inspection" alone counts too.
  if (/^inspection\b/i.test(String(task.added_by ?? '')))
    return 'a proposal from the inspection queue: the owner decides whether a guard is worth building';
  // A rule would make every trigger one that starts its tasks; the owner turns that on for each type (lib/typeTriggers.js).
  if (String(task.added_by ?? '').startsWith(require('./typeTriggers.js').BY)) return 'a proposal a task type made by itself: the owner accepts it, or sets on the type that its tasks start';
  return fromOutside(task, ctx);
}

/**
 * The same for what is packed or folded into the task (merged_from), at any depth: `batch pack` puts the parts' missions in
 * the new task, whose id and added_by are the pack's own. A part that is not in `tasks` (archived, removed) cannot be
 * checked, so the owner accepts that one too.
 */
function holdsOwnerOnly(task, ctx) {
  const byId = new Map((ctx.tasks ?? []).map((o) => [o?.id, o]));
  const seen = new Set([task.id]);
  const left = [task];
  while (left.length) {
    const { merged_from: ids } = left.pop();
    for (const id of Array.isArray(ids) ? ids : []) {
      if (seen.has(id)) continue;
      seen.add(id);
      const part = byId.get(id);
      if (!part) return `holds ${id}, which is not in the queue any more, so the owner accepts it`;
      const why = ownerOnly(part, ctx);
      if (why) return `holds ${id}, ${why}`;
      left.push(part);
    }
  }
  return null;
}

/**
 * Should the queue accept this proposal by itself?
 * @param {object} task
 * @param {{ enabled, classes, maxEstimateMin, maxValue }} rules rulesFor(...)
 * @param {{ protectedPaths?: string[], openLegalPlans?: Set<string>, undone?: Set<string>, tasks?: object[], plans?: () => object|null }} [ctx]
 *   tasks: the queue's tasks, to look up what a pack holds; without them no pack is accepted. plans: gives the plan register
 *   (githubIssues.js originOf); without it no task with a plan is accepted
 * @returns {{ accept: boolean, reason: string }}
 */
function autoAcceptDecision(task, rules, ctx = {}) {
  const no = (reason) => ({ accept: false, reason });
  if (!task || task.status !== 'proposed') return no(`not proposed (status ${task?.status ?? '?'})`);
  // ---- The hard rules: no setting overrides them ----
  if (task.class === 'D' || task.class === 'D+') return no(`class ${task.class} is never auto-accepted`);
  if ((task.waiting_on ?? []).length) return no(`waits on ${task.waiting_on.join(', ')}`);
  // A done command is a shell command the orchestrator runs (lib/doneCheck.js): the owner reads it before it runs.
  if (task.done_when != null) return no('has a done command (done_when), which the owner approves by hand');
  const legal = (task.labels ?? []).find((l) => {
    const s = String(l).toLowerCase();
    return LEGAL_LABELS.includes(s) || s.startsWith('legal') || s.startsWith('owner');
  });
  if (legal) return no(`has the label ${legal}`);
  if (task.plan && ctx.openLegalPlans?.has(task.plan))
    // Only plans.json shows the points, so the reason says where they are and how to close them.
    return no(
      `the plan entry ${task.plan} has open legal points; closing one is the owner's decision (legal.points of the entry in plans.json; ` +
        `after the owner's yes, set its status to resolved or not-relevant and save the whole field: ravenseat plan edit ${task.plan} --set '{"legal":{...}}')`,
    );
  const prot = ownsProtected(task, ctx.protectedPaths ?? []);
  if (prot) return no(`owns the protected path ${prot}`);
  const owner = ownerOnly(task, ctx) ?? holdsOwnerOnly(task, ctx);
  if (owner) return no(owner);
  // ---- The owner's rules ----
  const r = rules ?? DEFAULT_RULES;
  if (!r.enabled) return no('auto-accept is off');
  if (!(r.classes ?? []).includes(task.class))
    return no(`class ${task.class ?? '?'} is not in the rules (${(r.classes ?? []).join(', ') || 'none'})`);
  const estimate = L.estimate(task);
  if (r.maxEstimateMin != null && estimate > r.maxEstimateMin)
    return no(`estimate ${estimate} min is over ${r.maxEstimateMin}`);
  const value = Number(task.value ?? 5);
  if (r.maxValue != null && value > r.maxValue) return no(`value ${value} is over ${r.maxValue}`);
  return {
    accept: true,
    reason:
      `class ${task.class}, estimate ${estimate} min` +
      `${r.maxEstimateMin != null ? ` <= ${r.maxEstimateMin}` : ''}` +
      `${r.maxValue != null ? `, value ${value} <= ${r.maxValue}` : ''}`,
  };
}

/** The plan entries with at least one open legal point (queuePlan.LEGAL_OPEN), from the plan register. */
function openLegalPlans(reg) {
  const open = ['open', 'ai-assessed', 'to-lawyer'];
  const out = new Set();
  for (const p of reg?.entries ?? []) {
    const points = Array.isArray(p?.legal?.points) ? p.legal.points : [];
    if (points.some((x) => isObject(x) && open.includes(x.status ?? 'open'))) out.add(p.id);
  }
  return out;
}

/** The ids whose auto-accept was undone (never accepted again by itself). */
function undoneIds(queue) {
  return new Set((queue?.auto_accepted ?? []).filter((x) => x?.undone).map((x) => x.id));
}

/**
 * Applies the rules to the proposals in the queue (all of them, or only `ids`). Mutates `queue` (the caller writes under
 * the lock): approves through queueLogic.approve, adds a remark and a log entry per accepted task.
 * @returns {{ id: string, reason: string }[]} the accepted ones
 */
function applyAutoAccept(queue, rules, ctx = {}, { ids = null, now = new Date().toISOString() } = {}) {
  if (!rules?.enabled) return [];
  const undone = undoneIds(queue);
  const accepted = [];
  for (const o of queue?.tasks ?? []) {
    if (o.status !== 'proposed' || (ids && !ids.includes(o.id))) continue;
    const d = autoAcceptDecision(o, rules, { ...ctx, undone, tasks: queue.tasks });
    if (!d.accept) continue;
    const r = L.approve(queue, [o.id], now);
    if (r.error.length) continue;
    o.remarks = [...(o.remarks ?? []), `${now} auto-accepted by the owner's rules: ${d.reason}`];
    accepted.push({ id: o.id, reason: d.reason });
  }
  if (accepted.length) logAccepted(queue, accepted, now);
  return accepted;
}

/**
 * Writes the tasks that were approved without a click in the log, the last LOG_CAP. `now` is the time of the approval: the readers
 * tell these from the owner's own by id and time. Also for a task type that starts its own task (lib/typeTriggers.js).
 */
function logAccepted(queue, accepted, now) {
  queue.auto_accepted = [...(queue.auto_accepted ?? []), ...accepted.map((x) => ({ id: x.id, at: now, reason: x.reason }))].slice(-LOG_CAP);
}

/**
 * Undoes an auto-accept: back to proposed, when the task has not been started (status waiting, never started or picked).
 * Mutates `queue`; returns the error text or null.
 */
function undoAutoAccept(queue, id, now = new Date().toISOString()) {
  const entry = [...(queue?.auto_accepted ?? [])].reverse().find((x) => x?.id === id);
  if (!entry) return `${id} was not auto-accepted (ravenseat proposals log)`;
  if (entry.undone) return `${id}: the auto-accept was already undone`;
  const o = (queue.tasks ?? []).find((x) => x.id === id);
  if (!o) return `unknown task ${id}`;
  if (o.status !== 'waiting' || o.started || o.picked_by)
    return `${id} has moved on (status ${o.status}${o.started ? ', started' : ''}); it can no longer go back to proposed`;
  o.status = 'proposed';
  delete o.approved;
  o.remarks = [...(o.remarks ?? []), `${now} auto-accept undone, back to proposed`];
  entry.undone = now;
  return null;
}

/** One line per log entry, newest first ("2026-10-31 10:00  A-1  class K, estimate 30 min <= 60  (undone ...)"). */
function logLines(queue, { max = 50 } = {}) {
  return [...(queue?.auto_accepted ?? [])]
    .reverse()
    .slice(0, max)
    .map(
      (x) =>
        `${String(x.at ?? '').slice(0, 16).replace('T', ' ')}  ${x.id}  ${x.reason ?? ''}` +
        `${x.undone ? `  (undone ${String(x.undone).slice(0, 16).replace('T', ' ')})` : ''}`,
    );
}

/** The rules as one line ("on: classes K, estimate <= 60 min, any value"). */
function rulesText(r) {
  return (
    `${r.enabled ? 'on' : 'off'}: classes ${r.classes.join(', ') || 'none'}, ` +
    `${r.maxEstimateMin != null ? `estimate <= ${r.maxEstimateMin} min` : 'any estimate'}, ` +
    `${r.maxValue != null ? `value <= ${r.maxValue}` : 'any value'}`
  );
}

/**
 * The board's "Auto-accept proposals" section: the rules and the log (newest first) with whether Undo is possible now
 * (the same test as undoAutoAccept: the last entry for the id, not undone, the task waiting and never started or picked).
 */
function boardData(configRules, queue, { max = 50 } = {}) {
  const tasks = new Map((queue?.tasks ?? []).map((o) => [o.id, o]));
  const log = queue?.auto_accepted ?? [];
  const lastFor = new Map(log.map((x, i) => [x?.id, i]));
  const rows = log
    .map((x, i) => {
      const o = tasks.get(x?.id);
      const canUndo =
        lastFor.get(x?.id) === i && !x.undone && !!o && o.status === 'waiting' && !o.started && !o.picked_by;
      return { id: x.id, at: x.at, reason: x.reason ?? '', undone: x.undone ?? null, title: o?.title ?? null, canUndo };
    })
    .reverse()
    .slice(0, max);
  return { rules: rulesFor(configRules, queue), allowedClasses: ALLOWED_CLASSES, log: rows };
}

/**
 * The board's save (POST /api/proposals) as `queue.mjs proposals auto ...` arguments. The body:
 * { enabled, classes, maxEstimateMin, maxValue } (all required, null = no cap). Validated here and again by queue.mjs.
 * @returns {{ args: string[] } | { error: string }}
 */
function boardArgs(b) {
  if (!isObject(b)) return { error: 'invalid body' };
  const change = {
    enabled: b.enabled,
    classes: b.classes,
    maxEstimateMin: b.maxEstimateMin ?? null,
    maxValue: b.maxValue ?? null,
  };
  const error = rulesError(change);
  if (error.length) return { error: error.join('; ') };
  return {
    args: [
      'proposals',
      'auto',
      change.enabled ? 'on' : 'off',
      '--classes',
      change.classes.length ? change.classes.join(',') : 'none',
      '--max-estimate',
      change.maxEstimateMin == null ? 'none' : String(change.maxEstimateMin),
      '--max-value',
      change.maxValue == null ? 'none' : String(change.maxValue),
    ],
  };
}

/**
 * A task with no size of its own (content_min missing), such as an imported GitHub issue (GH-1): its estimate counts
 * the default 30 minutes. The proposal views say "size not set" so the owner sizes it at approval.
 */
const SIZE_NOT_SET = 'size not set';
const sizeNotSet = (o) => o != null && o.content_min == null;
/** The hint after an approval of tasks without a size. */
const sizeHint = (ids, cli = 'ravenseat') =>
  ids.map((id) => `${id} has no size set (content_min), so it counts as 30 min until you set one: ${cli} edit ${id} --json '{"content_min":60}'.`);

module.exports = {
  SIZE_NOT_SET,
  sizeNotSet,
  sizeHint,
  boardData,
  boardArgs,
  DEFAULT_RULES,
  ALLOWED_CLASSES,
  LEGAL_LABELS,
  LOG_CAP,
  logAccepted,
  rulesFor,
  rulesError,
  ownsProtected,
  missionNamesProtected,
  autoAcceptDecision,
  openLegalPlans,
  undoneIds,
  applyAutoAccept,
  undoAutoAccept,
  logLines,
  rulesText,
};
