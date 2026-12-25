// =============================================================
// queueDiff.js: what changed in the queue since a plugin's last copy of it, as events (PLUGIN-EVENTS-2). The time log has no
// row that says a task merged, changed status or got a question. The names are lib/pluginEvents.js QUEUE_NAMES, the user-facing
// reference is plugin/docs/queue/plugins.md, and the background reader (lib/pluginPump.js) calls this and keeps the copies.
//
// ONLY READS queue.json and plans.json: no lock is taken and nothing is written in or next to them. Every writer replaces
// the whole file with a rename, so a read gives one whole version. It compares contents, so it does not matter who wrote:
// a command, the board, a finished store commit or an edit by hand.
//
// A COPY holds only what is compared (about 100 bytes per task): { v, mark, tasks, archived, open, resolved, plans }. It is
// one plugin's own, so an event is never lost when the reader ends before the plugin took it.
//
// NO FALSE EVENTS:
//   - a file that cannot be read or parsed, or is no queue: read() gives null, and the reader looks again. A plan register
//     that cannot be read keeps the copy's plans and holds nothing else back;
//   - no copy yet: diff() gives a first copy and no event;
//   - a task that moved to the archive is in queue.archived: no event, but for a status the copy had not seen. Back from
//     the archive, it is not new;
//   - a task that is gone in another way (undo, a restored file) gives no event and stays in the copy, so it is not new
//     when it comes back with the same added_at.
//
// NOT SEEN: what happens and is undone between two looks, and the steps in between. Texts that change (a title, a question,
// a finding, an answer that is replaced) give no event; a plan entry does.
//
// openQuestionIds and hiddenQuestionIds are also what every count of open owner questions uses (the pulse, the status
// bar, run --once, the hooks, the chat status, the mascot, Plans).
//
// Used by: lib/pluginPump.js, and the counts above. Tested in tests/orchestrator/lib/__tests__/queueDiff.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const PE = require('./pluginEvents.js');
const { parseJson } = require('./stateFile.js');

const VERSION = 1;
const QUEUE_FILE = 'queue.json';
const PLANS_FILE = 'plans.json';
const ENDED = new Set(['done', 'cancelled']);

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (map, id) => (Object.hasOwn(map, id) ? map[id] : undefined);
const text = (v) => (typeof v === 'string' && v ? v : null);
const sha = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);
/** The older of two equal values, so the copies of many looks share their parts in memory. */
const same = (before, now) => (before !== undefined && JSON.stringify(before) === JSON.stringify(now) ? before : now);

/** Changes when one of the files does. A file that is not there is part of it. */
function signature(folder, fsImpl = fs) {
  return [QUEUE_FILE, PLANS_FILE]
    .map((name) => {
      try {
        const s = fsImpl.statSync(path.join(folder, name));
        return `${s.ino}:${s.size}:${s.mtimeMs}`;
      } catch (e) {
        return String(e?.code ?? 'unreadable'); // error-ignored: read() says what it means
      }
    })
    .join('|');
}

/**
 * The queue and the plan register as they are now, or null when the queue cannot be read (try again at the next look).
 * plans: null when that file cannot be read. whole: both were read. mark: the same for the same contents.
 */
function read(folder, fsImpl = fs) {
  let queueText;
  let queue;
  try {
    queueText = fsImpl.readFileSync(path.join(folder, QUEUE_FILE), 'utf8');
    queue = parseJson(queueText);
  } catch {
    return null; // error-ignored: half written, locked or not there
  }
  if (!isObject(queue) || !Array.isArray(queue.tasks)) return null;
  let plansText = '';
  let plans = null;
  try {
    plansText = fsImpl.readFileSync(path.join(folder, PLANS_FILE), 'utf8');
    plans = parseJson(plansText);
  } catch (e) {
    if (e?.code === 'ENOENT') plans = { entries: [] }; // no plan was ever made
  }
  if (!isObject(plans) || !Array.isArray(plans.entries)) plans = null;
  return { queue, plans, whole: plans !== null, mark: sha(`${sha(queueText)}${plans ? sha(plansText) : ''}`) };
}

// ---- The parts of a copy ------------------------------------------------------------------------------------------------

const itemsOf = (o) => (Array.isArray(o.review_items) ? o.review_items : []).filter((x) => isObject(x) && x.key != null);

/** What is compared on a task. A task that has ended holds nothing, as logic/base.js holdOf says. */
function slimTask(o) {
  const live = !ENDED.has(o.status);
  return {
    status: text(o.status),
    added: text(o.added_at),
    commit: text(o.merge_commit),
    held: live && isObject(o.hold),
    parked: live && Boolean(o.parked),
    value: Number(o.value) || 0,
    bonus: Number(o.priority_bonus) || 0,
    findings: itemsOf(o).filter((x) => x.status === 'open').map((x) => String(x.key)),
  };
}

const questionsOf = (queue) => (isObject(queue?.question) ? queue.question : {});
const resolvedOf = (queue) => (Array.isArray(queue?.resolved) ? queue.resolved : []).map(String);

/**
 * The ids of the questions the owner can answer now: not resolved, and not waiting for a task (`after`). Every count of
 * what waits on the owner takes it from here, so a checkpoint is in none of them before its stage is done.
 */
function openQuestionIds(queue) {
  const { questionHidden } = require('./logic/questions.js');
  const questions = questionsOf(queue);
  const done = new Set(resolvedOf(queue));
  return Object.keys(questions).filter((id) => isObject(questions[id]) && !done.has(id) && !questionHidden(queue, id));
}

/**
 * The registered questions that are neither answered nor open: for a reader that also takes ids from `waiting_on` or a
 * plan entry, where an id without a registered question still counts.
 * @returns {Set<string>}
 */
function hiddenQuestionIds(queue) {
  const seen = new Set([...resolvedOf(queue), ...openQuestionIds(queue)]);
  return new Set(Object.keys(questionsOf(queue)).filter((id) => !seen.has(id)));
}

const slimPlans = (plans) => Object.fromEntries(plans.entries.filter((p) => isObject(p) && p.id != null).map((p) => [String(p.id), sha(JSON.stringify(p))]));

/** Is this a copy that diff() can use? */
function isCopy(c) {
  return isObject(c) && c.v === VERSION && typeof c.mark === 'string' && isObject(c.tasks) && Object.values(c.tasks).every((t) => isObject(t) && Array.isArray(t.findings)) && isObject(c.archived) && Array.isArray(c.open) && Array.isArray(c.resolved) && (c.plans === null || isObject(c.plans));
}

// ---- The events ---------------------------------------------------------------------------------------------------------

/** The events of one task that the copy knew as `was`. */
function taskEvents(o, was, now, add) {
  const title = text(o.title);
  if (was.value !== now.value || was.bonus !== now.bonus)
    add('task.priority-changed', `${was.value},${was.bonus}>${now.value},${now.bonus}`, { title, from: { value: was.value, priority_bonus: was.bonus }, to: { value: now.value, priority_bonus: now.bonus } });
  for (const [field, kind, why] of [['held', 'hold', o.hold], ['parked', 'parked', o.parked]]) {
    if (!was[field] && now[field]) add('task.on-hold', kind, { title, kind, reason: text(why?.reason) });
    // A task that ended was not released: its status says what happened.
    else if (was[field] && !now[field] && !ENDED.has(now.status)) add('task.released', kind, { title, kind });
  }
  if (was.status !== now.status) add('task.status-changed', `${was.status}>${now.status}`, { title, from: was.status, to: now.status });
  if (now.commit && now.commit !== was.commit) add('task.merged', now.commit, { title, commit: now.commit, branch: text(o.branch) });
  const before = new Set(was.findings);
  for (const x of itemsOf(o)) {
    const key = String(x.key);
    if (x.status === 'open' && !before.has(key)) add('review.finding-opened', key, { finding: key, item: x });
    else if (x.status === 'closed' && before.has(key)) add('review.finding-closed', key, { finding: key, item: x });
  }
}

/**
 * Ids and the queue's own words. They are sent as they are: a value in .env that is also such a word (MODE=review) would
 * hide it, and a plugin compares them.
 */
const PLAIN = new Set(['status', 'from', 'to', 'kind', 'change', 'commit', 'branch', 'question', 'finding', 'plan', 'class', 'type', 'project']);
/** The same in a review finding (`item`). */
const PLAIN_ITEM = new Set(['key', 'status']);

function redactedText(v) {
  if (typeof v === 'string') return require('./storeText.js').storeText(v);
  if (Array.isArray(v)) return v.map(redactedText);
  return isObject(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redactedText(x)])) : v;
}

const redactedBut = (plain, o) => Object.fromEntries(Object.entries(o).map(([k, x]) => [k, plain.has(k) ? x : redactedText(x)]));

/** An event's data with every text in it redacted, as the time log's remark is (lib/storeText.js), but not the plain fields. */
const redacted = (data) => ({ ...redactedBut(PLAIN, data), ...(isObject(data.item) ? { item: redactedBut(PLAIN_ITEM, data.item) } : {}) });

const questionData = (id, q) => ({
  question: id,
  type: text(q?.type),
  text: text(q?.text),
  choices: Array.isArray(q?.choices) ? q.choices : [],
  recommendation: text(q?.recommendation),
  context: text(q?.context),
});

/**
 * What changed since a copy. Pure.
 * @param {object|null} before a plugin's copy; null: it has none, and starts from now without an event
 * @param {object} seen what read() gave
 * @param {number} [at] the time of an event when the file does not say when it was written
 * @returns {{ events: object[], copy: object }} copy: the next `before`
 */
function diff(before, seen, at = Date.now()) {
  if (before && before.mark === seen.mark) return { events: [], copy: before };
  const { queue, plans } = seen;
  const first = before === null;
  const old = before ?? { mark: '', tasks: {}, archived: {}, open: [], resolved: [], plans: null };
  const events = [];
  const adder = (time, task) => (name, key, data) =>
    // The id is made from the copy it was compared with, so a change that is found again after a kill has the same id.
    void (first || events.push(PE.queueEventOf({ id: `${old.mark}-${sha(JSON.stringify([name, task, key]))}`, time, name, task, data: redacted(data) })));
  const timeOf = (v) => (Number.isFinite(Date.parse(v)) ? v : new Date(at).toISOString());

  const time = timeOf(queue.changed);
  const tasks = {};
  const archived = same(old.archived, isObject(queue.archived) ? queue.archived : {});
  for (const o of queue.tasks) {
    if (!isObject(o) || o.id == null) continue;
    const id = String(o.id);
    const add = adder(time, id);
    const now = slimTask(o);
    let was = own(old.tasks, id);
    if (was && was.added !== now.added) was = undefined; // another task with the same id
    else if (!was && own(old.archived, id) !== undefined) was = { ...now, status: text(old.archived[id]) };
    if (!was) {
      add('task.created', now.added ?? '', { title: text(o.title), status: now.status, class: text(o.class), project: text(o.project), added_by: text(o.added_by) });
      was = { ...now, commit: null, held: false, parked: false, findings: [] };
    }
    taskEvents(o, was, now, add);
    tasks[id] = same(own(old.tasks, id), now);
  }
  for (const [id, was] of Object.entries(old.tasks)) {
    if (Object.hasOwn(tasks, id)) continue;
    const status = text(own(archived, id));
    if (status === null) tasks[id] = was;
    else if (status !== was.status) adder(time, id)('task.status-changed', `${was.status}>${status}`, { title: null, from: was.status, to: status });
  }

  const resolved = same(old.resolved, resolvedOf(queue));
  const open = same(old.open, openQuestionIds(queue));
  const questions = questionsOf(queue);
  const opened = new Set(old.open);
  for (const id of open) if (!opened.has(id)) adder(time, text(questions[id].track))('question.opened', id, questionData(id, questions[id]));
  const answered = new Set(old.resolved);
  for (const id of resolved) {
    if (answered.has(id)) continue;
    const q = own(questions, id);
    const r = isObject(queue.resolutions) ? own(queue.resolutions, id) : null;
    adder(time, text(q?.track))('question.answered', id, { ...questionData(id, q), answer: text(r?.answer), by: text(r?.by) });
  }

  // A register that cannot be read, or is suddenly empty, changes nothing.
  let slim = plans ? slimPlans(plans) : null;
  if (!slim || (old.plans && !Object.keys(slim).length)) slim = old.plans;
  else if (old.plans) {
    const add = adder(timeOf(plans.changed), null);
    const merged = isObject(plans.archive) ? plans.archive : {};
    for (const p of plans.entries) {
      const id = isObject(p) && p.id != null ? String(p.id) : null;
      if (id === null || own(old.plans, id) === slim[id]) continue;
      add('plan.changed', `${id}:${slim[id]}`, { plan: id, title: text(p.title), change: own(old.plans, id) === undefined ? 'added' : 'changed' });
    }
    for (const id of Object.keys(old.plans))
      if (!Object.hasOwn(slim, id)) add('plan.changed', `${id}:gone`, { plan: id, title: text(own(merged, id)?.title), change: Object.hasOwn(merged, id) ? 'merged' : 'removed' });
  }
  return { events, copy: { v: VERSION, mark: seen.mark, tasks, archived, open, resolved, plans: same(old.plans ?? undefined, slim) } };
}

module.exports = { signature, read, diff, isCopy, openQuestionIds, hiddenQuestionIds };
