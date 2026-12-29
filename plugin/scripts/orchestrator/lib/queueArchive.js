// =============================================================
// queueArchive.js: done and cancelled tasks older than history.archiveDoneAfterDays (default 30; null = never) move
// from queue.json to the archive, one file per month in <dataFolder>/queue-archive/ (owner decision B5, ARCHIVE-SHARDS-1).
//
// Why: queue.json only grew. Every command reads and parses it, the board sends it, and most of it was finished work
// nobody changes again. The archive keeps that work, read-only, out of the file every command parses.
//
// WHICH TASKS (candidates): status done or cancelled, seen so by the archive for more than N days, last touched more
// than N days ago (the latest of done, delivered, started, picked_at, added_at, t_merge, any other top-level time on the
// task such as a QA close, and every changelog entry or undo that names the task, so a task whose last change can still
// be undone stays), and none of these:
//   - an open task (not done, not cancelled) names it in depends_on, fixes or qa_original;
//   - its QA is not settled (qa_status waiting or deviation).
// Gate and kickstart tasks move like any other (ARCHIVE-GATE-1): their readers (cli/gate.mjs, cli/kickstart.mjs,
// cli/catalog.mjs, cli/checks.mjs, cli/inspection.mjs) read the queue with its archive, so a declined one stays declined.
// A task without any readable time is never a candidate.
//
// IN GROUPS (SCAN-HIST-1): a step rewrites the whole month file under the queue lock, so an ordinary queue write moves the
// due tasks and questions only when GROUP_SIZE of them are due or the oldest has been due for a day; then all of them
// move. `ravenseat archive` moves what is due at once.
//
// SEEN SINCE: not every status change leaves a time on the task (a cancel does not), so the pass keeps
// queue.terminal_since = { <id>: <time it first saw the task done or cancelled> } and a task moves only N days after
// that. A task that is open again loses its entry. So nothing moves in the first N days after the setting is turned on
// (or after an upgrade): every finished task is first seen then.
//
// THE FILES (ARCHIVE-SHARDS-1): one file per month of archived_at (UTC), <dataFolder>/queue-archive/<YYYY-MM>.json, each
// { version: 1, tasks: [...], questions? }, each task as it was in queue.json plus archived_at. A task without a readable
// archived_at is in undated.json. After the split an archive step writes the current month's file only (when the clock was
// set back, a task with a row in a later month goes into that month instead, 1 ms after that row, so the newest row is
// always the one archived last).
// queue-archive.json stays as the format marker { version: 2, layout: "months", ... } with no tasks in it: an older plugin
// stops there with "written by a newer Ravenseat: update the plugin" (lib/formatVersion.js) and neither writes nor empties
// anything. queue.json keeps `archived`: { <id>: <status> } for every moved task, so an id is never given out again (the
// id generators and cli/context.mjs write read it) and a dependency on an archived task still counts as done
// (lib/conflicts.js).
//
// THE SPLIT: before this the whole archive was in queue-archive.json (version 1). The first archive step that moves
// something puts its tasks in the month files, keeps the old file byte for byte as queue-archive-before-months.json, and
// writes the marker LAST. By hand it is undone by copying that file back over queue-archive.json (tasks archived later are
// in the month files only, so keep those). Cut off part way, the old file is still there: readers join all the files by
// id (the newest archived_at wins), so a task in both counts once, and the next step does the split again from all of them
// (a row already in a month file stays there).
//
// THE ORDER (crash safe): the archive is written first (atomically: a temporary file, a rename, and a .prev copy of
// the month file before, lib/stateFile.js), and only then does the caller's queue let go of the tasks. A crash between the
// two leaves a task in both files: readers take the queue's copy (withArchive), and the next pass writes it again by id, so
// there is never a duplicate. A broken file is never written over: a broken month file reads as a broken archive that names
// the file, and stops the steps that would write it (doctor shows it too). All of this runs inside the queue write
// (cli/context.mjs write), under the queue lock, and never from a track's worktree.
//
// READING: lookup(folder, id) finds one task, withArchive(queue, folder) is the queue with the archived tasks added last,
// marked archived: true (read-only: the queue's own copy wins on an id in both). restore(queue, folder, ids) puts tasks
// back in the queue (a new task depends on one, or names it in fixes). The row stays in its month file, so a queue.json put
// back from before the restore still finds the task; a reader that lists or counts the archive next to the queue takes
// withArchive or notInQueue, so the task counts once. When it is archived again in a later month, the older row stays where
// it is: the store commit picks its own write order, so a step that also took that row out could stop with the task in
// neither month. A task can thus have a row in several months, and the files are only read joined (join: each id once, the
// newest archived_at wins), which is the row that is shown, counted and restored.
//
// THE OWNER LOG (lib/ownerLog.js): it is keyed per task in the queue. A moved task's rows simply leave the set the log
// is compared with; a pass adds no row and removes none from the log, so nothing that moved can make receive or merge
// stop later. A restored task brings its rows back, and they are recorded by the write that restores it.
//
// NEXT PASS: nextPass(queue, { days }) says when the next pass moves something (doctor, `ravenseat archive`).
//
// RESOLVED QUESTIONS (ARCHIVE-RUN-1): queue.question and queue.resolutions only grew (187 resolved questions, about
// 240 KB of a 1.7 MB queue.json on 17.12, none open). The same pass moves a question's text and its resolution to the
// archive's `questions` map ({ <id>: { question?, resolution?, archived_at } }) when all of these hold:
//   - its id is in queue.resolved (an open question never moves);
//   - no open task (not done, not cancelled) names it in waiting_on, merge_waiting_on or a block's `registered` list;
//   - its last time (the resolution's time, the question's added_at) is more than N days ago. No time: it stays.
// A resolution with an answer not yet entered in the decision log (logged is not true) stays in the queue, since
// `resolutions --unlogged` and `--mark-logged` work on the queue's copy; only the question's text moves then, and the
// resolution follows on a pass after it is logged. The id stays in queue.resolved (the blockers read that list), and queue.archived_questions lists the moved ids. An
// archived question an open task names again comes back on the next write (the archive keeps its copy). Readers:
// withArchive and withArchivedQuestions put them back read-only (the queue's own copy wins).
// Readers of queue.resolutions that see only the queue's copy (KS-S35, cicd-RV57 gap L1): cli/catalog.mjs (a question's
// answer), lib/eventStatistics.js and lib/queueStatistics.js (owner actions and the question-to-answer median),
// lib/taskHistory.js through cli/view.mjs (the board's history wraps it), lib/awaySummary.js (only answers since the
// last session, newer than N days, so it loses nothing). An archived answer drops out of the first four until their
// callers read withArchivedQuestions; that follow-up is proposed as its own task.
//
// THE CHANGELOG: lib/logic/edit.js already keeps only the last CHANGELOG_MAX (20) entries, which is the undo window, and
// moves the rest to changelog-archive.jsonl; this pass does not touch it.
//
// Tested in lib/__tests__/queueArchive.test.ts, archiveStamp.test.ts (cacheStamp and the caches keyed on it),
//__tests__/historyFlow.test.ts and __tests__/archiveCommand.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const FAM = require('./store/families.js');

const FILE_NAME = 'queue-archive.json';
/** The folder of the month files, and the file a split keeps the old archive in (see THE FILES and THE SPLIT). */
const MONTHS_DIR = 'queue-archive';
const OLD_NAME = 'queue-archive-before-months.json';
/** The version of queue-archive.json that says the tasks are in the month files (lib/formatVersion.js knows it). */
const MONTHS_VERSION = 2;
const UNDATED = 'undated';
const MONTH_FILE = /^(?:\d{4}-(?:0[1-9]|1[0-2])|undated)\.json$/;
const DAY_MS = 86_400_000;
/** This many due tasks and questions make an ordinary write archive them at once (IN GROUPS in the header). */
const GROUP_SIZE = 25;
const TERMINAL = new Set(['done', 'cancelled']);
const TIME_FIELDS = ['done', 'delivered', 'started', 'picked_at', 'added_at', 't_merge'];

const isObject = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const listOf = (x) => (Array.isArray(x) ? x : x == null || x === '' ? [] : [x]).map(String);

/** queue-archive.json in a data folder: the format marker, or the whole archive before the split. */
function archiveFile(folder) {
  return path.join(folder, FILE_NAME);
}

/** The setting: a whole number of days >= 0, or null (never). Anything else is never too; doctor names it. */
function daysOf(config) {
  const v = config?.history?.archiveDoneAfterDays;
  return Number.isInteger(v) && v >= 0 ? v : null;
}

/** The ids queue.json keeps for its archived tasks. */
function archivedIds(queue) {
  return isObject(queue?.archived) ? Object.keys(queue.archived) : [];
}

/** The latest change per task id in the changelog (an entry's time and its undo's), in ms. */
function lastTouchedByLog(queue) {
  const out = new Map();
  const bump = (id, t) => {
    const ms = Date.parse(t ?? '');
    if (Number.isFinite(ms) && !(out.get(id) >= ms)) out.set(id, ms);
  };
  for (const e of Array.isArray(queue?.changelog) ? queue.changelog : []) {
    if (!isObject(e)) continue;
    for (const c of Array.isArray(e.changes) ? e.changes : []) {
      if (c?.id == null) continue;
      bump(String(c.id), e.at);
      if (isObject(e.undone)) bump(String(c.id), e.undone.at);
    }
  }
  return out;
}

/**
 * The tasks that move now (see WHICH TASKS in the header), in queue order. Pure.
 * @param {{ tasks?: object[], changelog?: object[] }} queue
 * @param {{ days: number|null, now?: number }} o
 */
function candidates(queue, { days, now = Date.now() }) {
  if (!Number.isInteger(days) || days < 0) return [];
  return dueTimes(queue, { days, now })
    .filter((d) => d.due < now)
    .map((d) => d.task);
}

/**
 * Every task that can move once its time has come, with that time in ms (`due`: the later of when the archive first saw
 * it finished, `seen`, and when it was last touched, plus N days; it moves on a write after `due`), in queue order.
 * A finished task not stamped yet counts as seen `now` (the next write stamps it so). Pure.
 * @returns {{ task: object, due: number }[]}
 */
function dueTimes(queue, { days, now = Date.now() }) {
  if (!Number.isInteger(days) || days < 0) return [];
  const tasks = Array.isArray(queue?.tasks) ? queue.tasks : [];
  const held = new Set();
  const open = new Set();
  for (const o of tasks) {
    if (!isObject(o) || TERMINAL.has(o.status)) continue;
    if (o.id != null) open.add(String(o.id));
    for (const id of [...listOf(o.depends_on), ...listOf(o.fixes), ...listOf(o.qa_original)]) held.add(id);
  }
  // A part folded into a host stays while the host is open: the host's start, receive and close read its parts
  // (logic/foldParts.js partsOf), so archiving one would drop its mission and checks silently (audit P0-3, 12.12).
  for (const o of tasks) if (isObject(o) && o.id != null && o.folded_into != null && open.has(String(o.folded_into))) held.add(String(o.id));
  const byLog = lastTouchedByLog(queue);
  const since = isObject(queue?.terminal_since) ? queue.terminal_since : {};
  const out = [];
  for (const o of tasks) {
    if (!isObject(o) || o.id == null || !TERMINAL.has(o.status)) continue;
    const id = String(o.id);
    if (held.has(id)) continue;
    if (o.qa_status === 'waiting' || o.qa_status === 'deviation') continue;
    const stamped = Date.parse(since[id] ?? '');
    const seen = Number.isFinite(stamped) ? stamped : now;
    const times = TIME_FIELDS.map((f) => Date.parse(o[f] ?? '')).filter(Number.isFinite);
    for (const v of Object.values(o)) if (typeof v === 'string' && ISO.test(v)) times.push(Date.parse(v));
    if (byLog.has(id)) times.push(byLog.get(id));
    const known = times.filter(Number.isFinite);
    if (!known.length) continue;
    out.push({ task: o, due: Math.max(seen, ...known) + days * DAY_MS });
  }
  return out;
}

/** The question ids an open task (not done, not cancelled) names: waiting_on, merge_waiting_on and its blocks' `registered`. */
function namedQuestions(queue) {
  const out = new Set();
  for (const o of Array.isArray(queue?.tasks) ? queue.tasks : []) {
    if (!isObject(o) || TERMINAL.has(o.status)) continue;
    for (const id of [...listOf(o.waiting_on), ...listOf(o.merge_waiting_on)]) out.add(id);
    for (const b of Array.isArray(o.blocks) ? o.blocks : []) if (isObject(b)) for (const id of listOf(b.registered)) out.add(id);
  }
  return out;
}

/** A resolution moves with its question unless it has an answer not yet entered in the decision log (logged: true). */
const resolutionMoves = (r) => !(isObject(r) && r.answer != null && r.logged !== true);

/** The question ids queue.json keeps for its archived questions. */
function archivedQuestionIds(queue) {
  return Array.isArray(queue?.archived_questions) ? queue.archived_questions.map(String) : [];
}

/**
 * The resolved questions that move now (see RESOLVED QUESTIONS in the header), as ids. Pure.
 * @param {{ tasks?: object[], question?: object, resolutions?: object, resolved?: string[] }} queue
 * @param {{ days: number|null, now?: number }} o
 */
function questionCandidates(queue, o) {
  return dueQuestions(queue, o).map((d) => d.id);
}

/** questionCandidates with the time each became due, in ms: { id, due }[]. Pure. */
function dueQuestions(queue, { days, now = Date.now() }) {
  if (!Number.isInteger(days) || days < 0) return [];
  const q = isObject(queue?.question) ? queue.question : {};
  const res = isObject(queue?.resolutions) ? queue.resolutions : {};
  const resolved = new Set(listOf(queue?.resolved));
  const named = namedQuestions(queue);
  const out = [];
  for (const id of new Set([...Object.keys(q), ...Object.keys(res)])) {
    if (!resolved.has(id) || named.has(id)) continue;
    const r = res[id];
    // An unlogged answer stays in the queue; only the question's text can move then.
    if (!(id in q) && !resolutionMoves(r)) continue;
    const known = [Date.parse(isObject(r) ? (r.time ?? '') : ''), Date.parse(isObject(q[id]) ? (q[id].added_at ?? '') : '')].filter(Number.isFinite);
    if (!known.length) continue;
    const due = Math.max(...known) + days * DAY_MS;
    if (due < now) out.push({ id, due });
  }
  return out;
}

/**
 * When the next archive pass moves something, for doctor and `ravenseat archive` (QUEUE-ARCHIVE-2). Pure.
 *   { off: true }                    the setting is null (or invalid): nothing is ever archived
 *   { now: n, ids }                  n tasks are due already: `ravenseat archive` moves them, or a write (IN GROUPS)
 *   { at: <ISO>, count: n, ids }     nothing is due yet; on that UTC day the first n tasks become due
 *   { count: 0 }                     no finished task can move (none, or all held)
 */
function nextPass(queue, { days, now = Date.now() }) {
  if (!Number.isInteger(days) || days < 0) return { off: true };
  const list = dueTimes(queue, { days, now });
  const ready = list.filter((d) => d.due < now);
  if (ready.length) return { now: ready.length, ids: ready.map((d) => String(d.task.id)) };
  if (!list.length) return { count: 0 };
  const first = Math.min(...list.map((d) => d.due));
  const endOfDay = Date.UTC(new Date(first).getUTCFullYear(), new Date(first).getUTCMonth(), new Date(first).getUTCDate() + 1);
  const that = list.filter((d) => d.due < endOfDay);
  return { at: new Date(first).toISOString(), count: that.length, ids: that.map((d) => String(d.task.id)) };
}

/** One line for nextPass (doctor's history row and `ravenseat archive`). */
function nextPassText(np, cli = 'ravenseat') {
  if (np.off) return 'archiving is off (history.archiveDoneAfterDays: none)';
  if (np.now) return `${np.now} finished task(s) are due now: \`${cli} archive\` moves them, and so does a queue write once ${GROUP_SIZE} are due or the oldest has been due for a day`;
  if (!np.count) return 'no finished task can be archived yet (none, or each is still named by an open task, in QA, or a gate)';
  return `next archive pass moves ${np.count} task(s) on ${np.at.slice(0, 10)}`;
}

/**
 * Keeps queue.terminal_since (see SEEN SINCE in the header; `queue` is changed in place): stamps the done and cancelled
 * tasks it has not seen yet with `now`, and drops the entries of tasks that are open again or gone. Returns whether it
 * changed anything.
 */
function stamp(queue, now = Date.now()) {
  const tasks = Array.isArray(queue?.tasks) ? queue.tasks : [];
  const old = isObject(queue.terminal_since) ? queue.terminal_since : {};
  const next = {};
  const at = new Date(now).toISOString();
  let changed = false;
  for (const o of tasks) {
    if (!isObject(o) || o.id == null || !TERMINAL.has(o.status)) continue;
    const id = String(o.id);
    next[id] = old[id] ?? at;
    if (!old[id]) changed = true;
  }
  if (Object.keys(old).some((id) => !(id in next))) changed = true;
  if (changed || queue.terminal_since !== undefined) queue.terminal_since = next;
  return changed;
}

/** The last parsed archive files, per path: { mtimeMs, size, value }, and the joined archive per folder: { seen, value }. */
const keptFiles = new Map();
const kept = new Map();
const sameFile = (a, b) => !!a && !!b && a.mtimeMs === b.mtimeMs && a.size === b.size;

/** Freezes parsed JSON all the way down, so no reader can change the kept copy (a write to it throws). */
function freezeAll(x) {
  for (const k in x) if (x[k] !== null && typeof x[k] === 'object') freezeAll(x[k]);
  return Object.freeze(x);
}

/** A file's stat, or null: the read says what is wrong with the file, and nothing is kept then. */
function statOf(file, f) {
  try {
    return f.statSync(file);
  } catch {
    return null; // error-ignored: see above
  }
}

/** The month a task or question belongs to: its archived_at in UTC as YYYY-MM, or 'undated'. */
function monthOf(x) {
  const ms = Date.parse(x?.archived_at ?? '');
  if (!Number.isFinite(ms)) return UNDATED;
  const month = new Date(ms).toISOString().slice(0, 7);
  return MONTH_FILE.test(`${month}.json`) ? month : UNDATED;
}

/** The month files in the folder, oldest first (undated before them): { found, names, error? }. */
function monthFiles(folder, f) {
  const dir = path.join(folder, MONTHS_DIR);
  let names;
  try {
    names = f.readdirSync(dir);
  } catch (e) {
    if (e?.code === 'ENOENT') return { found: false, names: [] };
    return { found: true, names: [], error: `${dir} cannot be read (${e?.code ?? e?.message ?? e})` };
  }
  const rank = (n) => (n === `${UNDATED}.json` ? '' : n);
  return { found: true, names: names.map(String).filter((n) => MONTH_FILE.test(n)).sort((x, y) => (rank(x) < rank(y) ? -1 : 1)) };
}

/**
 * One archive file read now: { state: 'missing' | 'ok' | 'broken', tasks, questions, text?, months?, error?, newer? }.
 * months: queue-archive.json is the marker and the tasks are in the month files. `newer`: the line that stops a write,
 * when a newer Ravenseat wrote the file (lib/formatVersion.js); its tasks can still be read.
 */
function readFile(folder, shown, f) {
  const file = path.join(folder, ...shown.split('/'));
  let text;
  try {
    text = f.readFileSync(file, 'utf8');
  } catch (e) {
    if (e?.code === 'ENOENT') return { state: 'missing', tasks: [], questions: {} };
    return { state: 'broken', tasks: [], questions: {}, error: `${file} cannot be read (${e?.code ?? e?.message ?? e})` };
  }
  let newer = null;
  try {
    const s = require('./stateFile.js').parseJson(text);
    newer = require('./formatVersion.js').newerFormat(s, shown);
    const months = shown === FILE_NAME && isObject(s) && s.version === MONTHS_VERSION;
    if (isObject(s) && (Array.isArray(s.tasks) || months))
      return {
        state: 'ok',
        tasks: listOfTasks(s.tasks),
        questions: isObject(s.questions) ? s.questions : {},
        text,
        ...(months ? { months } : {}),
        ...(newer ? { newer } : {}),
      };
  } catch {
    /* below */
  }
  return { state: 'broken', tasks: [], questions: {}, error: newer ?? `${file} does not parse; nothing was archived (fix it or move it away)`, ...(newer ? { newer } : {}) };
}
const listOfTasks = (x) => (Array.isArray(x) ? x.filter((o) => isObject(o) && o.id != null) : []);

/** readFile through the kept copies: parsed again only when the file's time or size changed, and frozen. */
function readKept(folder, shown, f) {
  const file = path.join(folder, ...shown.split('/'));
  const before = statOf(file, f);
  const had = keptFiles.get(file);
  if (had && sameFile(before, had)) return had.value;
  keptFiles.delete(file);
  const { text: _text, ...value } = readFile(folder, shown, f);
  // Replaced while it was read: which file the text came from is not known, so it is not kept.
  if (value.state !== 'ok' || !sameFile(before, statOf(file, f))) return value;
  keptFiles.set(file, { mtimeMs: before.mtimeMs, size: before.size, value: freezeAll(value) });
  return value;
}

/**
 * Every archive file: { main, months: [{ name, ...}], error? }. queue-archive.json is read FIRST: a split that lands in
 * between puts the month files down before the marker, so a marker seen here has all of them next to it.
 */
function readFiles(folder, f, one = readFile) {
  const main = one(folder, FILE_NAME, f);
  const list = monthFiles(folder, f);
  const months = list.names.map((name) => ({ name, ...one(folder, `${MONTHS_DIR}/${name}`, f) }));
  return { main, months, error: list.error ?? (main.months && !list.found ? monthsGone(folder) : null) };
}
/** The marker is there, but the folder with the tasks is not: that is no empty archive. */
const monthsGone = (folder) =>
  `${path.join(folder, MONTHS_DIR)} is missing, and ${FILE_NAME} says the archive is there; nothing was archived (put the folder back)`;

const archivedMs = (x) => {
  const ms = Date.parse(x?.archived_at ?? '');
  return Number.isFinite(ms) ? ms : -Infinity;
};

/** The files' tasks and questions as one archive, each id once: the newest archived_at wins (a question part by part). */
function join(parts) {
  const tasks = new Map();
  const questions = {};
  for (const p of parts) {
    for (const o of p.tasks) {
      const id = String(o.id);
      const had = tasks.get(id);
      if (had && archivedMs(o) < archivedMs(had)) continue;
      tasks.delete(id);
      tasks.set(id, o);
    }
    for (const [id, x] of Object.entries(p.questions)) {
      const had = questions[id];
      if (!isObject(had) || !isObject(x)) questions[id] = isObject(had) ? had : x;
      else questions[id] = archivedMs(x) < archivedMs(had) ? { ...x, ...had } : { ...had, ...x };
    }
  }
  return { tasks: [...tasks.values()], questions };
}

/** readFiles as one answer (the shape load gives). One broken file makes the archive broken, and the error names it. */
function answerOf({ main, months, error }) {
  const parts = [main, ...months];
  const newer = parts.find((p) => p.newer)?.newer;
  const bad = parts.find((p) => p.state === 'broken');
  if (error || bad) return { state: 'broken', tasks: [], questions: {}, error: bad?.error ?? error, ...(newer ? { newer } : {}) };
  return { state: parts.some((p) => p.state === 'ok') ? 'ok' : 'missing', ...join(parts), ...(newer ? { newer } : {}) };
}

/** Every archive file's path, time and size as one text, or null when the folder or one of the files cannot be looked at. */
function seenNow(folder, f) {
  const list = monthFiles(folder, f);
  if (list.error) return null;
  const out = [];
  for (const n of [FILE_NAME, ...list.names.map((x) => `${MONTHS_DIR}/${x}`)]) {
    try {
      const s = f.statSync(path.join(folder, ...n.split('/')));
      out.push(`${n}|${s.mtimeMs}:${s.size}`);
    } catch (e) {
      if (e?.code !== 'ENOENT') return null;
      out.push(`${n}|none`);
    }
  }
  return out.join('|');
}

let unseen = 0;
/**
 * The archive's part of a cache key, for every cache built on withArchive, load or readFresh: a short text that changes
 * when any archive file is written, added or removed. queue-archive.json alone is not enough: after the split it is a
 * fixed marker. When the files cannot be looked at, each call gives a new text, so nothing kept is taken as fresh. Cheap
 * enough for every ask: one folder listing and one stat per month, no file is read. Never throws.
 */
function cacheStamp(folder, { fsImpl = fs } = {}) {
  const seen = seenNow(folder, fsImpl);
  if (seen === null) return `unseen-${(unseen += 1)}`;
  return require('node:crypto').createHash('sha1').update(seen).digest('hex').slice(0, 16);
}

/**
 * The archive: { state: 'missing' | 'ok' | 'broken', tasks, questions, error? }. A file is read again only when its time
 * or size changed. The tasks and questions in it are frozen (a change to one throws): what goes back into the queue is
 * read with readFresh.
 */
function load(folder, { fsImpl = fs } = {}) {
  const key = archiveFile(folder);
  const before = seenNow(folder, fsImpl);
  const had = kept.get(key);
  if (had && before !== null && had.seen === before) return { ...had.value };
  kept.delete(key);
  const value = answerOf(readFiles(folder, fsImpl, readKept));
  if (value.state !== 'ok' || before === null || before !== seenNow(folder, fsImpl)) return value;
  // The parsed files are frozen already (readKept); the joined list and map are frozen here.
  Object.freeze(value.tasks);
  for (const x of Object.values(value.questions)) if (isObject(x)) Object.freeze(x);
  Object.freeze(value.questions);
  kept.set(key, { seen: before, value: Object.freeze(value) });
  return { ...value };
}

/** The archive read from the files now, as objects of the caller's own; nothing is kept (lib/crossRepo.js too). */
function readFresh(folder, { fsImpl = fs } = {}) {
  return answerOf(readFiles(folder, fsImpl));
}

/**
 * Writes the files of an archive step one by one, in the order given (month files, the kept old archive, the marker), each
 * atomically and with its family's .prev copy. cli/context.mjs stages them in its store transaction instead.
 */
function save(folder, files, f = fs) {
  for (const x of files) {
    const fam = FAM.family(x.family);
    const file = x.id === undefined ? path.join(folder, fam.file) : path.join(folder, fam.dir, x.id);
    require('./store/fileBackend.js').writeText(file, x.text, { fs: f, backup: fam.backup, json: true });
  }
}

/**
 * The text of a month file (or of an archive from before the split): a task list, or { tasks, questions } (the questions
 * map is left out while it is empty, so an archive without questions reads as before).
 */
// PERF (11.12): compact, like queue.json (indentation was about a third of the bytes).
const archiveText = (content) => {
  const tasks = Array.isArray(content) ? content : Array.isArray(content?.tasks) ? content.tasks : [];
  const questions = !Array.isArray(content) && isObject(content?.questions) && Object.keys(content.questions).length ? content.questions : null;
  return `${JSON.stringify(questions ? { version: 1, tasks, questions } : { version: 1, tasks })}\n`;
};

/** The marker's text (see THE FILES). It has no task list on purpose: an older plugin then says why instead of showing none. */
const markerText = () =>
  `${JSON.stringify({ version: MONTHS_VERSION, layout: 'months', folder: MONTHS_DIR, note: `The archived tasks are in ${MONTHS_DIR}/, one file per month. Keep this file: it stops an older Ravenseat.` })}\n`;

/** Tasks and questions per month file, by their archived_at: a Map of file name to { tasks, questions }. */
function byMonth({ tasks, questions }) {
  const out = new Map();
  const into = (x) => {
    const name = `${monthOf(x)}.json`;
    if (!out.has(name)) out.set(name, { tasks: [], questions: {} });
    return out.get(name);
  };
  for (const o of tasks) into(o).tasks.push(o);
  for (const [id, x] of Object.entries(questions)) into(x).questions[id] = x;
  return out;
}

/**
 * `tasks` and `questions` archived now, each with an archived_at no older than its rows in `had` (a joined archive): when
 * the clock was set back since, one millisecond after the newest row, so what was archived last is what a reader gets.
 */
function stampAfter({ tasks, questions }, had) {
  const rows = new Map(had.tasks.map((o) => [String(o.id), o]));
  const after = (x, row) => (archivedMs(row) > archivedMs(x) ? { ...x, archived_at: new Date(archivedMs(row) + 1).toISOString() } : x);
  return {
    tasks: tasks.map((o) => after(o, rows.get(String(o.id)))),
    questions: Object.fromEntries(Object.entries(questions).map(([id, x]) => [id, after(x, had.questions[id])])),
  };
}

/**
 * The files one archive step writes, for `tasks` and `questions` archived at `at`: once the archive is split the current
 * month's file (and a later month's, for a task with a row there: stampAfter); before that every month, the old file
 * under its new name and the marker (THE SPLIT). A row in another month's file always stays (READING). In one file join
 * keeps each id once: a task already there (a crash between the two writes, or archived again in the same month) is
 * replaced, and a question keeps the part the queue no longer has (a question whose answer was logged later).
 * @returns {{ files?: { family: string, id?: string, text: string }[], error?: string }}
 */
function stepFiles(folder, { tasks, questions, at }, f = fs) {
  const stop = (x) => (x.state === 'broken' ? x.error : x.newer);
  const write = (names, parts) =>
    names.map((name) => ({ family: 'archive-months', id: name, text: archiveText(join(parts.map((p) => p.get(name)).filter(Boolean))) }));
  const main = readFile(folder, FILE_NAME, f);
  if (stop(main)) return { error: stop(main) };
  if (main.months) {
    const list = monthFiles(folder, f);
    if (list.error || !list.found) return { error: list.error ?? monthsGone(folder) };
    // A later month than the current one is there only when the clock was set back, so this normally reads one file.
    const current = `${monthOf({ archived_at: at })}.json`;
    const names = list.names.filter((n) => n === current || (n > current && n !== `${UNDATED}.json`));
    const months = new Map(names.map((n) => [n, readFile(folder, `${MONTHS_DIR}/${n}`, f)]));
    // An unreadable later month does not stop this month's step: its rows are not known, and it is not written.
    const fresh = byMonth(stampAfter({ tasks, questions }, join([...months.values()].filter((m) => !stop(m)))));
    const bad = [...fresh.keys()].map((n) => months.get(n)).find((m) => m && stop(m));
    if (bad) return { error: stop(bad) };
    return { files: write([...fresh.keys()], [months, fresh]) };
  }
  const found = readFiles(folder, f);
  const all = answerOf(found);
  if (stop(all)) return { error: stop(all) };
  const old = byMonth(join([found.main]));
  const months = new Map(found.months.map((m) => [m.name, m]));
  const fresh = byMonth(stampAfter({ tasks, questions }, all));
  return {
    files: [
      ...write([...new Set([...months.keys(), ...old.keys(), ...fresh.keys()])], [old, months, fresh]),
      ...(found.main.state === 'ok' ? [{ family: 'archive-old', text: found.main.text }] : []),
      { family: 'queue-archive', text: markerText() },
    ],
  };
}

/**
 * A read-only view (withArchive marks its archived questions archived: true) written back into queue.json: those copies
 * leave the queue again (`queue` is changed in place); the archive has them. An open task that names one brings it back.
 */
function dropViewCopies(queue) {
  for (const key of ['question', 'resolutions']) {
    const m = queue?.[key];
    if (!isObject(m) || !Object.values(m).some((x) => isObject(x) && x.archived === true)) continue;
    queue[key] = Object.fromEntries(Object.entries(m).filter(([, x]) => !(isObject(x) && x.archived === true)));
  }
}

/** Puts archived questions back in `queue` (changed in place; the archive keeps its copy). Returns the ids that came back. */
function restoreQuestions(queue, archived, ids) {
  const back = [];
  for (const id of ids) {
    const x = archived[id];
    if (!isObject(x)) continue;
    if (isObject(x.question) && !queue.question?.[id]) queue.question = { ...(isObject(queue.question) ? queue.question : {}), [id]: x.question };
    if (isObject(x.resolution) && !queue.resolutions?.[id]) queue.resolutions = { ...(isObject(queue.resolutions) ? queue.resolutions : {}), [id]: x.resolution };
    back.push(id);
  }
  if (back.length) queue.archived_questions = archivedQuestionIds(queue).filter((id) => !back.includes(id));
  return back;
}

/**
 * Moves the candidates from `queue` (changed in place) to the archive (see THE ORDER in the header). Never throws.
 * @param {object} queue
 * @param {{ folder: string, days: number|null, now?: number, grouped?: boolean, save?: (files: object[]) => void, fsImpl?: object }} o
 *   grouped: an ordinary queue write (IN GROUPS in the header); false moves everything that is due
 *   save: where the files of the step go instead of the disk (cli/context.mjs write stages them in the same store
 *   transaction as queue.json, step 7: the files then change together or not at all)
 *   save receives [{ family, id?, text }] (stepFiles); the store writes them by family and path, not in this order
 * @returns {{ moved: string[], questions: string[], restoredQuestions?: string[], error?: string }}
 *   questions: the resolved questions moved (see RESOLVED QUESTIONS in the header)
 */
function archiveDone(queue, { folder, days, now = Date.now(), grouped = false, save: saveTo = null, fsImpl = fs }) {
  try {
    if (!Number.isInteger(days) || days < 0) return { moved: [], questions: [] };
    stamp(queue, now);
    dropViewCopies(queue);
    const dueTasks = dueTimes(queue, { days, now }).filter((d) => d.due < now);
    const dueQs = dueQuestions(queue, { days, now });
    const due = [...dueTasks, ...dueQs].map((d) => d.due);
    const wait = grouped && due.length < GROUP_SIZE && !due.some((t) => t < now - DAY_MS);
    const list = wait ? [] : dueTasks.map((d) => d.task);
    const qids = wait ? [] : dueQs.map((d) => d.id);
    const named = namedQuestions(queue);
    const back = archivedQuestionIds(queue).filter((id) => named.has(id));
    if ((!list.length && !qids.length && !back.length) || !folder) return { moved: [], questions: [] };
    // An archived question an open task names again comes back first (the archive keeps its copy).
    let restoredQuestions = [];
    if (back.length) {
      const cur = readFresh(folder, { fsImpl });
      if (cur.state === 'broken') return { moved: [], questions: [], error: cur.error };
      restoredQuestions = restoreQuestions(queue, cur.questions, back);
    }
    if (!list.length && !qids.length) return { moved: [], questions: [], restoredQuestions };
    const at = new Date(now).toISOString();
    const ids = new Set(list.map((o) => String(o.id)));
    // PERF (11.12): the start fingerprints are hashes for receive only, no use in the archive.
    const lean = ({ claude_fp, control_fp, ...rest }) => rest;
    const questions = {};
    const resGone = new Set();
    for (const id of qids) {
      const x = { archived_at: at };
      if (queue.question?.[id] !== undefined) x.question = queue.question[id];
      const r = queue.resolutions?.[id];
      if (r !== undefined && resolutionMoves(r)) {
        x.resolution = r;
        resGone.add(id);
      }
      questions[id] = x;
    }
    const step = stepFiles(folder, { tasks: list.map((o) => ({ ...lean(o), archived_at: at })), questions, at }, fsImpl);
    // A broken file, or one a newer Ravenseat wrote: before both ways out (saveTo and save).
    if (step.error) return { moved: [], questions: [], restoredQuestions, error: step.error };
    if (typeof saveTo === 'function') saveTo(step.files);
    else save(folder, step.files, fsImpl);
    // Only now does the queue let go of them.
    if (ids.size) {
      queue.tasks = queue.tasks.filter((o) => !(isObject(o) && ids.has(String(o.id))));
      queue.archived = { ...(isObject(queue.archived) ? queue.archived : {}) };
      for (const o of list) {
        queue.archived[String(o.id)] = o.status;
        delete queue.terminal_since[String(o.id)];
      }
    }
    if (qids.length) {
      const gone = new Set(qids);
      const without = (m, out) => Object.fromEntries(Object.entries(m).filter(([id]) => !out.has(id)));
      if (isObject(queue.question)) queue.question = without(queue.question, gone);
      if (isObject(queue.resolutions)) queue.resolutions = without(queue.resolutions, resGone);
      queue.archived_questions = [...new Set([...archivedQuestionIds(queue), ...qids])];
    }
    return { moved: [...ids], questions: qids, restoredQuestions };
  } catch (e) {
    return { moved: [], questions: [], error: `the archive could not be written (${e?.code ?? e?.message ?? e}); nothing was archived` };
  }
}

/** One archived task by id (a copy), or null. */
function lookup(folder, id) {
  const o = load(folder).tasks.find((t) => String(t.id) === String(id));
  return o ? { ...o } : null;
}

/** The archived tasks (as load gives them, frozen) without those the queue has again, for a list or a count of both. */
function notInQueue(queue, folder) {
  const have = new Set((Array.isArray(queue?.tasks) ? queue.tasks : []).map((o) => String(o?.id)));
  return load(folder).tasks.filter((o) => !have.has(String(o.id)));
}

/** The file an archived task is in: its month file, or queue-archive.json before the split. */
function fileOf(folder, task) {
  const file = path.join(folder, MONTHS_DIR, `${monthOf(task)}.json`);
  return fs.existsSync(file) ? file : archiveFile(folder);
}

/**
 * The queue with the archived tasks added last, each marked archived: true (a new object; the queue is not changed).
 * A task in both files is the queue's copy.
 */
const brokenSaid = new Set();
function withArchive(queue, folder) {
  const tasks = Array.isArray(queue?.tasks) ? queue.tasks : [];
  const got = folder ? load(folder) : { state: 'missing', tasks: [] };
  // A broken archive was left out without a word, so history looked empty (audit, 11.12): one stderr line per process.
  if (got.state === 'broken' && !brokenSaid.has(folder)) {
    brokenSaid.add(folder);
    process.stderr.write(`WARNING: ${got.error}\n`);
  }
  const extra = got.tasks;
  const withQ = mergeQuestions(queue, got.questions);
  if (!extra.length) return withQ;
  const have = new Set(tasks.map((o) => String(o?.id)));
  return { ...withQ, tasks: [...tasks, ...extra.filter((o) => !have.has(String(o.id))).map((o) => ({ ...o, archived: true }))] };
}

/** The queue with archived questions and resolutions added under queue.question and queue.resolutions (the queue's wins). */
function mergeQuestions(queue, archived) {
  const ids = isObject(archived) ? Object.keys(archived) : [];
  if (!ids.length) return queue;
  const question = {};
  const resolutions = {};
  for (const id of ids) {
    const x = archived[id];
    if (!isObject(x)) continue;
    if (isObject(x.question)) question[id] = { ...x.question, archived: true };
    if (isObject(x.resolution)) resolutions[id] = { ...x.resolution, archived: true };
  }
  return {
    ...queue,
    question: { ...question, ...(isObject(queue?.question) ? queue.question : {}) },
    resolutions: { ...resolutions, ...(isObject(queue?.resolutions) ? queue.resolutions : {}) },
  };
}

/**
 * The queue with only the archived questions and resolutions added (a new object; `ravenseat resolutions` and the
 * board's task history), each marked archived: true. The queue's own copy wins.
 */
function withArchivedQuestions(queue, folder) {
  return folder ? mergeQuestions(queue, load(folder).questions) : queue;
}

/**
 * Puts archived tasks back in `queue` (changed in place) and takes them off queue.archived. The archive keeps its copy
 * (READING in the header).
 * @returns {{ restored: string[], missing: string[] }}
 */
function restore(queue, folder, ids) {
  const want = [...new Set(listOf(ids))];
  const have = new Set((queue.tasks ?? []).map((o) => String(o?.id)));
  const arch = readFresh(folder).tasks;
  const restored = [];
  const missing = [];
  for (const id of want) {
    if (have.has(id)) continue;
    const o = arch.find((t) => String(t.id) === id);
    if (!o) {
      missing.push(id);
      continue;
    }
    const { archived_at: _at, archived: _flag, ...task } = o;
    queue.tasks.push(task);
    if (isObject(queue.archived)) delete queue.archived[id];
    restored.push(id);
  }
  return { restored, missing };
}

/**
 * The tasks and questions the folder's queue.json has as archived and the archive does not have, as one line, or null. A
 * month file that is gone reads as a smaller archive, so only this comparison shows it. `queue` is read before the
 * archive (the archive is written first, THE ORDER).
 */
function notFoundText(queue, cur) {
  const have = new Set(cur.tasks.map((o) => String(o.id)));
  const tasks = archivedIds(queue).filter((id) => !have.has(id));
  const questions = archivedQuestionIds(queue).filter((id) => !isObject(cur.questions[id]));
  if (!tasks.length && !questions.length) return null;
  const what = [...(tasks.length ? [`${tasks.length} archived task(s)`] : []), ...(questions.length ? [`${questions.length} archived question(s)`] : [])];
  const all = [...tasks, ...questions];
  return `${what.join(' and ')} in queue.json are in no archive file (${all.slice(0, 5).join(', ')}${all.length > 5 ? ', ...' : ''}); a file in ${MONTHS_DIR}/ may be gone`;
}

/**
 * For doctor and `ravenseat archive --dry-run`: { tasks, bytes, state, error?, newer? } of the archive's files (newer: see
 * readFile). Here an archive that lacks something queue.json has as archived is broken too (notFoundText); reading and
 * archiving go on.
 */
function stats(folder) {
  let queue = null;
  try {
    queue = require('./stateFile.js').readQueueOrEmpty(path.join(folder, 'queue.json'));
  } catch {
    queue = null; // error-ignored: doctor has its own row for a queue.json it cannot read
  }
  const files = [FILE_NAME, ...monthFiles(folder, fs).names.map((n) => `${MONTHS_DIR}/${n}`)];
  const bytes = files.reduce((sum, n) => sum + (statOf(path.join(folder, ...n.split('/')), fs)?.size ?? 0), 0);
  const cur = load(folder);
  const lost = cur.state === 'broken' ? null : notFoundText(queue, cur);
  return { state: lost ? 'broken' : cur.state, tasks: cur.tasks.length, bytes, error: lost ?? cur.error, ...(cur.newer ? { newer: cur.newer } : {}) };
}

module.exports = {
  FILE_NAME,
  MONTHS_DIR,
  OLD_NAME,
  archiveFile,
  cacheStamp,
  daysOf,
  archivedIds,
  candidates,
  questionCandidates,
  namedQuestions,
  archivedQuestionIds,
  withArchivedQuestions,
  dueTimes,
  nextPass,
  nextPassText,
  stamp,
  load,
  readFresh,
  archiveDone,
  archiveText,
  lookup,
  notInQueue,
  fileOf,
  withArchive,
  restore,
  stats,
};
