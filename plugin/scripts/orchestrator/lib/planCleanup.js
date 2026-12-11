// =============================================================
// planCleanup.js: the computed verdicts for "Clean up plans" (owner 10.12, PC-1). One verdict per plan entry, each with
// one line of evidence, so the owner can close, keep or add a task with one click on the Plans view.
//
// WHY: the plan register grows with findings and ideas that are built, fixed or forgotten, and only task.plan linked an
// entry to its work. These rules read what is already known (the linked tasks, the main branch's commit subjects, the
// files a finding names, the plan check's dead paths, anchors and duplicates, and the age of the entry) and say what
// each entry most likely needs. Nothing is decided here: every write stays an owner click through the CLI.
//
// The verdicts, in the order they win (the first that applies is the row's verdict; all that apply are in `signals`):
//   in-queue        a linked task is open (waiting, running, picked, review, blocked or proposed): the ids.
//   built-close     every linked task is done ("built? close").
//   built-close     a commit on the base branch names the entry id ("built? close" with the sha).
//   maybe-fixed     a file the finding names changed after the finding was last reported.
//   dead-path       a source path that does not exist (plan check dead_paths).
//   anchor-miss     a source anchor that finds no heading (plan check anchor_misses).
//   duplicate       a possible duplicate of another entry (plan check duplicates).
//   add-task        maturity ready or planned, and no linked task ("add-as-task candidate").
//   stale           no change and no linked task for over STALE_DAYS days ("stale?").
//   ok              nothing to say.
// Dropped entries (priority drop) are already closed and are counted, not listed.
//
// The parts:
//   cleanup(reg, queue, ctx)   the rows and the counts; ctx carries the I/O results (pure).
//   commitNaming(ids, commits) the first commit whose subject names one of the ids, or null.
//   lastTouched(entry, reg)    the latest date the entry was created, changed, verified or reported (ISO), or null.
//
// Pure, without I/O. Used by cli/plans.mjs (`ravenseat plan cleanup [--json]`). Tested in
// lib/__tests__/planCleanup.test.ts.
// =============================================================
'use strict';

const P = require('./queuePlan.js');

/** The task statuses that count as "in the queue" (cancelled ones are left out by queueTasksFor). */
const OPEN_STATUSES = Object.freeze(['waiting', 'running', 'picked', 'review', 'blocked', 'proposed']);
/** The verdicts, in the order they win. */
const VERDICTS = Object.freeze([
  'in-queue',
  'built-close',
  'maybe-fixed',
  'dead-path',
  'anchor-miss',
  'duplicate',
  'add-task',
  'stale',
  'ok',
]);
/** The short label per verdict (the chip on the board). */
const LABELS = Object.freeze({
  'in-queue': 'in queue',
  'built-close': 'built? close',
  'maybe-fixed': 'maybe fixed',
  'dead-path': 'dead source path',
  'anchor-miss': 'anchor without heading',
  duplicate: 'possible duplicate',
  'add-task': 'add-as-task candidate',
  stale: 'stale?',
  ok: 'no action',
});
/** The one button per verdict (null: nothing to click). */
const ACTIONS = Object.freeze({
  'in-queue': null,
  'built-close': 'close',
  'maybe-fixed': 'close',
  'dead-path': 'edit',
  'anchor-miss': 'edit',
  duplicate: 'combine',
  'add-task': 'add-task',
  stale: 'keep',
  ok: null,
});
/** At most this many ids or files named in one evidence line. */
const LIST_MAX = 3;

const DAY_MS = 86_400_000;
const isObject = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const list = (xs) => (xs.length > LIST_MAX ? `${xs.slice(0, LIST_MAX).join(', ')}, +${xs.length - LIST_MAX} more` : xs.join(', '));
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const time = (iso) => {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
};

/**
 * The first commit (newest first, as git log gives them) whose subject names one of the ids as a whole word: "PL-7"
 * does not match "PL-70" or "XPL-7".
 * @param {string[]} ids
 * @param {{ sha: string, subject: string }[]} commits
 * @returns {{ sha: string, subject: string, id: string }|null}
 */
function commitNaming(ids, commits) {
  const tests = (ids ?? [])
    .filter((id) => typeof id === 'string' && id)
    .map((id) => ({ id, re: new RegExp(`(^|[^A-Za-z0-9_-])${escape(id)}(?![A-Za-z0-9_-])`) }));
  for (const c of commits ?? []) {
    if (!isObject(c) || typeof c.subject !== 'string') continue;
    const hit = tests.find((x) => x.re.test(c.subject));
    if (hit) return { sha: String(c.sha ?? ''), subject: c.subject, id: hit.id };
  }
  return null;
}

/**
 * The latest moment the entry was created, changed in the changelog, verified or reported again as a finding (ISO), or
 * null when none is known.
 */
function lastTouched(entry, reg) {
  const ids = new Set([entry.id, ...(entry.merged_from ?? [])]);
  const at = [entry.created, entry.changed, entry.verified?.date, entry.finding?.last];
  for (const c of reg?.changelog ?? [])
    if ((c?.changes ?? []).some((x) => ids.has(x?.id))) at.push(c.at);
  let best = null;
  for (const s of at) {
    const t = typeof s === 'string' ? time(s) : null;
    if (t != null && (best == null || t > best)) best = t;
  }
  return best == null ? null : new Date(best).toISOString();
}

/** The per-entry lookups from a plan check result (P.check): dead paths, anchor misses and duplicates. */
function checkIndex(check) {
  const by = (xs) => {
    const m = new Map();
    for (const x of xs ?? []) if (x?.id) m.set(x.id, [...(m.get(x.id) ?? []), x]);
    return m;
  };
  const dup = new Map();
  for (const d of check?.duplicates ?? [])
    for (const id of d?.ids ?? []) dup.set(id, [...(dup.get(id) ?? []), d]);
  return { dead: by(check?.dead_paths), anchors: by(check?.anchor_misses), dup };
}

/** All the signals that apply to one entry, in VERDICTS order. Each: { verdict, evidence, ...data }. */
function signalsFor(entry, reg, tasks, ctx, index, now) {
  const out = [];
  const linked = P.queueTasksFor(entry, tasks);
  const open = linked.filter((o) => OPEN_STATUSES.includes(o.status));
  const done = linked.filter((o) => o.status === 'done');

  if (open.length)
    out.push({
      verdict: 'in-queue',
      evidence: `${open.length} linked task(s) open: ${list(open.map((o) => `${o.id} ${o.status}`))}`,
      tasks: open.map((o) => o.id),
    });
  if (linked.length && done.length === linked.length)
    out.push({
      verdict: 'built-close',
      evidence: `all ${done.length} linked task(s) done: ${list(done.map((o) => o.id))}`,
      tasks: done.map((o) => o.id),
    });
  else if (!open.length) {
    const c = commitNaming([entry.id, ...(entry.merged_from ?? [])], ctx.commits);
    if (c)
      out.push({
        verdict: 'built-close',
        evidence: `commit ${c.sha} names ${c.id}: ${c.subject}`,
        sha: c.sha,
      });
  }

  const f = entry.finding;
  if (isObject(f) && Array.isArray(f.files) && f.files.length && typeof ctx.changedSince === 'function') {
    const since = f.last ?? f.reported ?? entry.created ?? null;
    const changed = since ? (ctx.changedSince(f.files, since) ?? []) : [];
    if (changed.length)
      out.push({
        verdict: 'maybe-fixed',
        evidence: `${changed.length} of ${f.files.length} named file(s) changed after ${String(since).slice(0, 10)}: ${list(changed)}`,
        files: changed,
      });
  }

  const dead = index.dead.get(entry.id) ?? [];
  if (dead.length)
    out.push({ verdict: 'dead-path', evidence: `source missing: ${list(dead.map((x) => x.path))}`, paths: dead.map((x) => x.path) });
  const miss = index.anchors.get(entry.id) ?? [];
  if (miss.length)
    out.push({
      verdict: 'anchor-miss',
      evidence: `no heading for ${list(miss.map((x) => `${x.path} ${x.anchor}`))}`,
      paths: miss.map((x) => x.path),
    });
  const dup = index.dup.get(entry.id) ?? [];
  if (dup.length) {
    const others = [...new Set(dup.flatMap((d) => d.ids.filter((id) => id !== entry.id)))];
    out.push({ verdict: 'duplicate', evidence: `with ${list(others)}: ${dup[0].reason}`, with: others });
  }

  if (!linked.length && (entry.maturity === 'ready' || entry.maturity === 'planned'))
    out.push({ verdict: 'add-task', evidence: `maturity ${entry.maturity} and no linked task` });

  const touched = lastTouched(entry, reg);
  const days = touched ? Math.floor((now.getTime() - Date.parse(touched)) / DAY_MS) : null;
  if (!linked.length && days != null && days > ctx.staleDays)
    out.push({
      verdict: 'stale',
      evidence: `no change for ${days} days (last ${touched.slice(0, 10)}) and no linked task`,
      days,
    });
  return out;
}

/**
 * The cleanup rows: one per entry that is not dropped, with the winning verdict, its evidence line and its button, plus
 * every signal that applied.
 * @param {{ entries?: object[], changelog?: object[] }} reg  the plan register (plans.json)
 * @param {{ tasks?: object[] }} queue
 * @param {{ commits?: { sha: string, subject: string }[], changedSince?: (files: string[], sinceIso: string) => string[],
 *   check?: { dead_paths?: object[], anchor_misses?: object[], duplicates?: object[] }, now?: Date, staleDays?: number }} ctx
 *   commits: the base branch's commit subjects, newest first; changedSince: the files (of those given) changed on the base
 *   branch after the moment; check: the plan check result (P.check).
 * @returns {{ rows: object[], counts: Record<string, number>, dropped: number, staleDays: number }}
 */
function cleanup(reg, queue, ctx = {}) {
  const now = ctx.now instanceof Date ? ctx.now : new Date();
  const staleDays = Number.isFinite(ctx.staleDays) ? ctx.staleDays : P.STALE_DAYS;
  const tasks = queue?.tasks ?? [];
  const index = checkIndex(ctx.check);
  const counts = Object.fromEntries(VERDICTS.map((v) => [v, 0]));
  const rows = [];
  let dropped = 0;
  for (const entry of reg?.entries ?? []) {
    if (!isObject(entry) || typeof entry.id !== 'string') continue;
    if (entry.priority === 'drop') {
      dropped += 1;
      continue;
    }
    const signals = signalsFor(entry, reg, tasks, { ...ctx, staleDays }, index, now);
    const top = signals[0] ?? { verdict: 'ok', evidence: 'no signal: linked tasks, commits, files, sources and age say nothing' };
    counts[top.verdict] += 1;
    rows.push({
      id: entry.id,
      title: entry.title ?? '',
      priority: entry.priority ?? null,
      maturity: entry.maturity ?? null,
      verdict: top.verdict,
      label: LABELS[top.verdict],
      evidence: top.evidence,
      action: ACTIONS[top.verdict],
      signals,
    });
  }
  rows.sort((x, y) => VERDICTS.indexOf(x.verdict) - VERDICTS.indexOf(y.verdict));
  return { rows, counts, dropped, staleDays };
}

module.exports = { OPEN_STATUSES, VERDICTS, LABELS, ACTIONS, cleanup, commitNaming, lastTouched };
