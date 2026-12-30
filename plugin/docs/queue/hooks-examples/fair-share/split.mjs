// split.mjs: who gets how many of the PC's tracks. Pure: no file and no clock of its own, so index.mjs hands both in.
//
// A project is { id, running, waiting, limit, granted, grantedAt, since, time }. waiting: the tasks that could start now.
// granted: the tracks its last fill was promised, which count as taken until its queue has been counted after that fill.
// since: how long it has waited for a track (ms), null when it has nothing to start.

/** A project that has not said anything for this long no longer counts: its session is closed or has crashed. */
export const STALE_MS = 30 * 60_000;
/** How long a promise stands before a new count of the queue may replace it: a fill starts its tasks within this time. */
export const GRANT_MS = 2 * 60_000;
/** Ravenseat's own bounds for a plugin's answer (lib/pluginDecide.js MAX_SLOTS). */
export const MOST = 20;
export const DEFAULT_LIMIT = 5;

export const isLimit = (n) => Number.isInteger(n) && n >= 1 && n <= MOST;
const isCount = (n) => Number.isInteger(n) && n >= 0;
const isTime = (n) => Number.isFinite(n) && Math.abs(n) < 8.64e15; // what a Date can hold

/** A time far ahead is as wrong as an old one: the clock was set back, and the file would count for hours. */
export const isFresh = (time, now) => Math.abs(now - time) <= STALE_MS;

/** A project's file as checked fields, or null when it is not a whole one. It is data from another process. */
export function projectOf(v, id) {
  if (v === null || typeof v !== 'object' || v.format !== 1) return null;
  const { name, folder, running, waiting, limit, granted, grantedAt, since, time } = v;
  if (typeof name !== 'string' || !name || typeof folder !== 'string' || !folder) return null;
  if (![running, waiting, limit, granted].every(isCount) || !isTime(time)) return null;
  if (![grantedAt, since].every((t) => t === null || isTime(t))) return null;
  return { id, name, folder, running, waiting, limit, granted, grantedAt, since, time };
}

/** The tracks a project has, or has been promised. */
export const held = (p) => Math.max(p.running, p.granted);
/** The most it can use now. Its own limit never takes away a track that runs. A promise is for tasks that still count as waiting. */
const wanted = (p) => Math.max(held(p), Math.min(p.limit, p.running + p.waiting));

/** The one that has waited longest first. The id decides a tie, so that every project works out the same. */
const byWait = (a, b) => (a.since ?? Number.MAX_VALUE) - (b.since ?? Number.MAX_VALUE) || (a.id < b.id ? -1 : 1);

/**
 * Each project's part of the PC's number. Everyone who can use a track has one, also when that is more than the number: no
 * project is starved. The rest goes out one at a time to the smallest part, so what one cannot use is lent to the others,
 * and a remainder goes to the one that has waited longest.
 * @returns {Map<string, number>} id -> tracks
 */
export function parts(projects, total) {
  const order = projects.filter((p) => wanted(p) > 0).sort(byWait);
  const part = new Map(projects.map((p) => [p.id, wanted(p) > 0 ? 1 : 0]));
  for (let left = total - order.length; left > 0; left--) {
    const next = order.filter((p) => part.get(p.id) < wanted(p)).reduce((low, p) => (low === null || part.get(p.id) < part.get(low.id) ? p : low), null);
    if (!next) break;
    part.set(next.id, part.get(next.id) + 1);
  }
  return part;
}

/**
 * The number of tracks a project may have now, from 1 to its own limit. Nothing is ever stopped, so a part that is lent out
 * is not free before a track of the borrower ends. What nobody can use now is added, for a task that gets ready later.
 * @param {object} me @param {object[]} others the other projects that count
 */
export function answerFor(me, others, total) {
  const all = [me, ...others];
  const part = parts(all, total);
  const free = total - others.reduce((n, p) => n + held(p), 0);
  const unused = total - all.reduce((n, p) => n + Math.max(held(p), part.get(p.id)), 0);
  return Math.max(1, Math.min(Math.min(part.get(me.id), free) + Math.max(0, unused), me.limit, MOST));
}

/** The project after a new count of its queue: { running, waiting, limit }. before: its last file, or null. */
export function counted(before, count, now) {
  const last = before && isFresh(before.time, now) ? before : null;
  const promised = last?.grantedAt != null && Math.abs(now - last.grantedAt) < GRANT_MS;
  return {
    ...count,
    granted: promised ? last.granted : 0,
    grantedAt: promised ? last.grantedAt : null,
    since: count.waiting ? Math.min(last?.since ?? now, now) : null,
    time: now,
  };
}

/** The project after its fill was promised `n` tracks. More than it has now: its wait starts again, behind the others. */
export const promised = (me, n, now) => ({
  ...me,
  granted: Math.min(n, me.running + me.waiting),
  grantedAt: now,
  since: me.waiting && n > me.running ? now : me.since,
});
