// =============================================================
// ownArea.js: an area of files a developer keeps for their own work (`ravenseat pick --area "src/auth/**" --until …`).
//
// An area is a record outside the queue (logic/external.js: no agent, no mission) with one field more,
// `area: { paths, until, by }`. There is no lock of its own: the ownership check (logic/conflicts.js conflictPart) asks
// areaPart here for such a row, so start, fill, next and the board all give the same reason. Two things differ from an
// ordinary record outside the queue:
//   - it holds every file in it, also one that two tasks could share (a soft lock), but only work that has not started:
//     a task that runs, is in review or is picked goes on, and one that only reads in the area is not held;
//   - it ends by itself at `until`. The check reads the time, so nothing has to run for it; closeOver tidies the row.
//
// Used by: logic/conflicts.js, cli/run.mjs (pick --area, fill), cli/merge/blocks.mjs (release).
// Tested in: tests/orchestrator/lib/__tests__/ownArea.test.ts and queueExternal.test.ts (the command).
// =============================================================

const USAGE = 'pick --area "src/auth/**" [--until tomorrow] [--by "<who>"]';
const UNTIL_FORMS = 'today, tomorrow, "tomorrow 12:00", 15:00, 2026-12-30 or 2026-12-30T15:00';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** Work that has started: an area names it and never holds it. */
const GOING = ['running', 'review', 'picked'];
const MAX_IDS = 8;
const MAX_FILES = 3;

const conflicts = () => require('./logic/conflicts.js');
const isGlob = (p) => /[*?]/.test(p);

/**
 * The paths of an area as stored: repo-relative with forward slashes, `src/auth/**` as the folder `src/auth/`, any other
 * glob as it is. A path that leads out of the repo is an error.
 * @param {string[]} list
 * @returns {{ paths: string[] } | { error: string }}
 */
function areaPaths(list) {
  const out = [];
  for (const raw of list ?? []) {
    const text = String(raw ?? '').trim();
    if (!text) continue;
    if (/^([a-z]:|[\\/])/i.test(text) || text.split(/[\\/]/).includes('..'))
      return { error: `--area ${text}: give a path inside the repo, such as "src/auth/**"` };
    let p = conflicts().norm(text).replace(/\/{2,}/g, '/');
    if (p === '' || p === '.') p = '**';
    const folder = p.replace(/\/\*\*(\/\*)?$/, '/');
    if (!isGlob(folder)) p = folder;
    else if (p.endsWith('/')) p += '**';
    if (!out.includes(p)) out.push(p);
  }
  return out.length ? { paths: out } : { error: `Name the files you work in: ${USAGE}` };
}

/** A stored path as a person writes it: the folder `src/auth/` is `src/auth/**`. */
const shown = (p) => (p.endsWith('/') ? `${p}**` : p);
const shownAll = (paths) => paths.slice(0, MAX_FILES).map(shown).join(', ') + (paths.length > MAX_FILES ? ` (+${paths.length - MAX_FILES})` : '');

/** Can a file under the folder (its path segments) match the glob (its segments)? */
function reaches(glob, folder) {
  if (!folder.length) return glob.length > 0;
  if (!glob.length) return false;
  const [g, ...rest] = glob;
  if (g === '**') return reaches(rest, folder) || reaches(glob, folder.slice(1));
  return require('./mergeGuard.js').globMatch(g, folder[0], { ignoreCase: true }) && reaches(rest, folder.slice(1));
}

/** Does an owned file or folder of a task meet one path of an area? */
function meets(file, p) {
  const C = conflicts();
  const f = C.norm(file);
  // A name without a slash at the end can be a file or a folder (src/auth): it covers both.
  if (!isGlob(p)) return C.fileOverlap(f, p) || (!p.endsWith('/') && C.fileOverlap(f, `${p}/`));
  if (f.endsWith('/')) return !p.includes('/') || reaches(p.split('/'), f.slice(0, -1).split('/'));
  return require('./mergeGuard.js').globMatch(p, f, { ignoreCase: true });
}

/** The first path of the area that the file or folder meets, or null. */
const areaHit = (file, paths) => (paths ?? []).find((p) => meets(file, p)) ?? null;

/** The last millisecond of a local day. */
const dayEnd = (y, m, d) => new Date(y, m, d, 23, 59, 59, 999).getTime();

/**
 * The end of an area from `--until`. Not given: the end of today. HH:MM and an ISO time are read as the away loop reads
 * them (lib/ownerWait.js parseUntil); a day alone lasts until its end.
 * @param {string|undefined} text
 * @returns {{ at: number } | { error: string }}
 */
function areaUntil(text, now = Date.now()) {
  const today = new Date(now);
  const inDays = (n) => dayEnd(today.getFullYear(), today.getMonth(), today.getDate() + n);
  if (text === undefined) return { at: inDays(0) };
  const s = String(text ?? '').trim().toLowerCase();
  const unread = { error: `--until "${s}" is not a time the queue can read. Use ${UNTIL_FORMS}.` };
  let at = null;
  const tomorrow = /^tomorrow\s+(\d{1,2}):(\d{2})$/.exec(s);
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (s === 'today') at = inDays(0);
  else if (s === 'tomorrow') at = inDays(1);
  else if (tomorrow) {
    const [h, min] = [Number(tomorrow[1]), Number(tomorrow[2])];
    if (h <= 23 && min <= 59) at = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1, h, min).getTime();
  } else if (day) {
    const [y, m, d] = [Number(day[1]), Number(day[2]) - 1, Number(day[3])];
    // 2026-02-31 would become 3 March: a day that does not exist is refused.
    if (new Date(y, m, d).getMonth() === m) at = dayEnd(y, m, d);
  } else at = require('./ownerWait.js').parseUntil(s.toUpperCase(), now);
  if (at === null) return unread;
  return at > now ? { at } : { error: `--until ${s} has passed. Use ${UNTIL_FORMS}.` };
}

/** The end of an area as a person reads it ("28 Dec 23:59", with the year when it is another one). */
function untilText(until, now = Date.now()) {
  const t = Date.parse(until ?? '');
  if (!Number.isFinite(t)) return 'it is released';
  const d = new Date(t);
  const two = (n) => String(n).padStart(2, '0');
  const year = d.getFullYear() === new Date(now).getFullYear() ? '' : ` ${d.getFullYear()}`;
  return `${d.getDate()} ${MONTHS[d.getMonth()]}${year} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** Is the time of an area over? An end that cannot be read never ends it: `release` does. */
function areaOver(row, now = Date.now()) {
  const t = Date.parse(row?.area?.until ?? '');
  return Number.isFinite(t) && t <= now;
}

/**
 * The conflict between a task and an area (the shape of conflicts.js conflictPart), or null: only for a task that has not
 * started, on a file it would change: its owned files, its hotspot_patch, and with `sharedPatch` its shared_patch
 * (ownership.sharedPatchCollides).
 */
function areaPart(candidate, row, { now = Date.now(), sharedPatch = true } = {}) {
  if (!['waiting', 'proposed'].includes(candidate.status) || areaOver(row, now)) return null;
  for (const f of [...(candidate.owned_files ?? []), ...(candidate.hotspot_patch ?? []), ...(sharedPatch ? (candidate.shared_patch ?? []) : [])]) {
    const hit = areaHit(f, row.area.paths);
    if (!hit) continue;
    const who = row.area.by ? `${row.area.by} works` : 'you work';
    return { type: 'file', name: conflicts().norm(f), with: row.id, text: `${who} in ${shown(hit)} until ${untilText(row.area.until, now)}` };
  }
  return null;
}

/** The areas not closed yet, in queue order. */
const openAreas = (queue) => (queue?.tasks ?? []).filter((o) => conflicts().isArea(o) && o.status === 'external');

const samePaths = (a, b) => a.length === b.length && a.every((p) => b.includes(p));

function close(queue, row, now) {
  return require('./logic/external.js').externalDone(queue, row.id, new Date(now).toISOString());
}

/** Closes the areas whose time is over and returns their ids. Changes `queue` (the caller holds the lock). */
function closeOver(queue, now = Date.now()) {
  const over = openAreas(queue).filter((o) => areaOver(o, now));
  for (const o of over) close(queue, o, now);
  return over.map((o) => o.id);
}

/**
 * Keeps an area for a developer. The same area by the same person again moves its end. Changes `queue` (the caller holds
 * the lock), and nothing on an error.
 * @param {{ tasks: object[] }} queue
 * @param {{ paths: string[], until?: string, by?: string|null, now?: number, files?: string[]|null }} o files: the files of
 *   the repo, to say when the area matches none; null = they could not be read
 * @returns {{ error: string } | { row: object, fresh: boolean, held: string[], free: number, unlisted: number,
 *   going: { id: string, status: string, files: string[] }[], matches: number|null }}
 *   held, free: the waiting tasks the area holds and does not hold; unlisted: the free ones that list no files
 */
function reserve(queue, { paths, until, by = null, now = Date.now(), files = null } = {}) {
  const p = areaPaths(paths);
  if (p.error) return p;
  const end = areaUntil(until, now);
  if (end.error) return end;
  closeOver(queue, now);
  const name = String(by ?? '').trim();
  const who = name && name.toLowerCase() !== 'you' ? name : null;
  let row = openAreas(queue).find((o) => o.area.by === who && samePaths(o.area.paths, p.paths));
  const fresh = !row;
  if (fresh) {
    const X = require('./logic/external.js');
    const r = X.externalAdd(queue, { name: `${who ?? 'your'} area ${shownAll(p.paths)}`, files: p.paths, now: new Date(now).toISOString() });
    if (r.error) return r;
    row = r.row;
    row.mission = 'Kept with ravenseat pick --area. Not a task: no ready task that would change these files starts before the end time or ravenseat release.';
  }
  row.area = { paths: p.paths, until: new Date(end.at).toISOString(), by: who };
  // With the paths: `external done "<name>"` ends the first row with the name, and two areas can have the same end.
  row.external_name = `${who ?? 'your'} area ${shownAll(p.paths)} until ${untilText(row.area.until, now)}`;

  const C = conflicts();
  const tasks = queue.tasks.filter((o) => o !== row && o.external !== true);
  const waiting = tasks.filter((o) => o.status === 'waiting');
  const held = waiting.filter((o) => C.conflictPart(o, row, { now }));
  const free = waiting.filter((o) => !held.includes(o));
  const going = tasks
    .filter((o) => GOING.includes(o.status))
    .map((o) => ({ id: o.id, status: o.status, files: C.effectiveClaims(o, { now }).filter((f) => areaHit(f, p.paths)) }))
    .filter((x) => x.files.length);
  return {
    row, fresh, going,
    held: held.map((o) => o.id),
    free: free.length,
    unlisted: free.filter((o) => !o.owned_files?.length && !o.shared_patch?.length && !o.hotspot_patch?.length).length,
    matches: files ? files.filter((f) => areaHit(f, p.paths)).length : null,
  };
}

/** What `pick --area` answers. */
function answerLines(r, { cli = 'ravenseat', now = Date.now() } = {}) {
  const { paths, until, by } = r.row.area;
  const where = shownAll(paths);
  const list = (xs, max) => xs.slice(0, max).join(', ') + (xs.length > max ? ` (+${xs.length - max})` : '');
  const waits = r.held.length
    ? `${r.held.length} ready ${r.held.length === 1 ? 'task waits' : 'tasks wait'} for it: ${list(r.held, MAX_IDS)}.`
    : 'No ready task waits for it.';
  const unlisted = r.unlisted ? ` (${r.unlisted} of them ${r.unlisted === 1 ? 'lists' : 'list'} no files, so the queue cannot tell)` : '';
  return [
    `${by ? `${by} works` : 'You work'} in ${where} until ${untilText(until, now)}${r.fresh ? '' : ' (the end time was moved)'}. No agent starts a task there before that.`,
    `${waits} ${r.free} ${r.free === 1 ? 'is' : 'are'} not affected${unlisted}.`,
    ...r.going.slice(0, MAX_IDS).map((x) => `${x.id} (${x.status}) already has files there and goes on: ${list(x.files, MAX_FILES)}.`),
    ...(r.going.length > MAX_IDS ? [`${r.going.length - MAX_IDS} more tasks already have files there and go on.`] : []),
    ...(r.matches === 0 ? [`No file matches ${where} now. The area is kept, and counts for a task that would add one there.`] : []),
    `To end it sooner: ${cli} release ${r.row.id}`,
  ];
}

/**
 * Ends an area now, by its id or its path. Null when `idOrPath` names no area and is no path (then it is a task's id).
 * @returns {null | { error: string } | { row: object }}
 */
function release(queue, idOrPath, now = Date.now()) {
  const x = String(idOrPath ?? '').trim();
  const byId = (queue?.tasks ?? []).find((o) => conflicts().isArea(o) && o.id === x);
  if (byId) return byId.status === 'external' ? close(queue, byId, now) : { error: `${x} has already ended: the agents can work there.` };
  const paths = areaPaths([x]).paths;
  const found = paths ? openAreas(queue).filter((o) => samePaths(o.area.paths, paths)) : [];
  if (found.length === 1) return close(queue, found[0], now);
  if (found.length) return { error: `More than one area is ${x}. Release one by its id: ${found.map((o) => o.id).join(', ')}` };
  return /[\\/*?]/.test(x) ? { error: `No area is kept for ${x}.` } : null;
}

/** The answer of `release` for an area. */
const releasedLine = (row) => `${shownAll(row.area.paths)} is free for the agents again (${row.id} ended).`;

module.exports = { areaPaths, areaHit, areaUntil, untilText, areaOver, areaPart, closeOver, reserve, answerLines, release, releasedLine };
