// =============================================================
// taskDiscussion.js: what was said about one task, joined into one list from what is stored already.
//
// Why: the plan, the objections, what was decided and why are all kept, but spread out. History (lib/taskHistory.js)
// shows ids and counts only, by design, and the panel lists only the open review items, so the reason a finding was
// rejected showed nowhere. This is the second view beside it, for `ravenseat info <id> --discussion` and the panel's
// "Discussion" fold, so the two never disagree. No store, field or setting of its own.
//
// AN ENTRY (oldest first): { time, who, kind, text, outcome }. time is ISO or null (an old record without one; it stands
// first), who and outcome can be null. text and outcome are whole and plain: control characters are out, white space is
// one space. The readers cut a long one (CUT). Kinds and where they come from:
//   plan            the description, else the start of the mission, at added_at
//   triage          triage_log
//   plan-review     plan_review (the newest; an earlier one is still an addition)
//   addition        bonus, without the entry that repeats the plan review, a triage verdict or an answer
//   finding         review_items at `added` with the outcome as it is now, and an outside review's findings (lib/xreview.js),
//                   which stand at the import's time because a verdict has none
//   closed, reopened  an earlier close of an item that was opened again, and the opening
//   question, answer  the task's questions, by the rule taskHistory.js uses (waiting_on, or an id that starts with "<id>.")
//   fix-round       resumed
//   outside-review  xreview imports
//
// The finding log's time is never used: for a review item it is the time the item was closed.
//
// Pure: the finding log comes through `readFindings`, called only when the task has an import. A log that cannot be read
// is said on that import, and the rest still shows. Never throws on odd fields: that part is left out.
// Tested in tests/orchestrator/lib/__tests__/taskDiscussion.test.ts and __tests__/historyFlow.test.ts.
// =============================================================
'use strict';

/** Where the readers cut a long text (the board has the same number, queue-board/board/panel.js DISCUSSION_CUT). */
const CUT = 300;
/** The `by` values that mean the owner (as lib/taskHistory.js). */
const OWNER_BY = new Set(['owner', 'theBoard']);

const isObj = (x) => x != null && typeof x === 'object' && !Array.isArray(x);
const list = (x) => (Array.isArray(x) ? x.filter(isObj) : []);
const map = (x) => (isObj(x) ? x : {});
const cut = (s, max = CUT) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** One plain line: no control characters and no marks that turn the reading direction. */
const plain = (x) =>
  (typeof x === 'string' || typeof x === 'number' ? String(x) : '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
const iso = (x) => {
  const t = typeof x === 'string' ? Date.parse(x) : NaN;
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};
const person = (by) => (OWNER_BY.has(plain(by)) ? 'you' : plain(by) || null);
const sha7 = (x) => (/^[0-9a-f]{7,64}$/i.test(x) ? x.slice(0, 7) : x);
const withNote = (head, note) => (plain(note) ? `${head}: ${plain(note)}` : head);
const counts = (s) => `H ${Number(s?.H) || 0}, M ${Number(s?.M) || 0}, L ${Number(s?.L) || 0}`;
const place = (file, line) => (plain(file) ? ` ${plain(file)}${Number.isInteger(line) ? `:${line}` : ''}` : '');

/** How an item was closed: "fixed in a5058c8", "moved to task B-2: Can wait", "rejected as wont-fix: <why>". */
function closedAs(d, { closed = null, by = null } = {}) {
  const ref = plain(d?.ref);
  const how = {
    fixed: `fixed in ${sha7(ref)}`,
    task: `moved to task ${ref}`,
    batch: `moved to batch task ${ref}`,
    rejected: `rejected as ${ref}`,
  };
  const head = Object.hasOwn(how, d?.kind) ? how[d.kind] : 'closed';
  const day = iso(closed)?.slice(0, 10);
  return withNote(`${head}${day ? ` on ${day}` : ''}${person(by) ? ` by ${person(by)}` : ''}`, d?.note);
}

/** What a plan review led to, in words (lib/planReview.js recordPlanReview). */
function planOutcome(r) {
  const parts = [plain(r.result) || 'recorded'];
  if (r.dropped) parts.push(`its ${plain(r.dropped)} named no file, so it was dropped`);
  if (r.clarify) parts.push('sent back: it named no file');
  if (r.question) parts.push(`asked you in ${plain(r.question)}`);
  if (r.kept_at) parts.push(`kept as planned${person(r.kept_by) ? ` by ${person(r.kept_by)}` : ''}`);
  return parts.join(', ');
}

/**
 * The discussion about one task (see the header).
 * @param {{ task: object, queue?: object|null, readFindings?: () => object[] }} o
 *   queue: with its archived questions put back (lib/queueArchive.js); readFindings: the finding log's rows
 * @returns {{ id: string|null, entries: { time: string|null, who: string|null, kind: string, text: string, outcome: string|null }[] }}
 */
function taskDiscussion({ task, queue = null, readFindings = () => [] } = {}) {
  if (!isObj(task) || !task.id) return { id: null, entries: [] };
  const id = String(task.id);
  const entries = [];
  const add = (time, who, kind, text, outcome = null) => {
    if (text || outcome) entries.push({ time: iso(time), who: who || null, kind, text, outcome });
  };

  // ---- The plan and what was said before the start ----
  add(task.added_at, person(task.added_by), 'plan', plain(task.description) || cut(plain(task.mission)));
  const verdicts = list(task.triage_log);
  for (const r of verdicts) add(r.at, person(r.by) ?? 'triage helper', 'triage', plain(r.note), plain(r.verdict) || null);
  const review = isObj(task.plan_review) ? task.plan_review : null;
  if (review) add(review.at, person(review.by) ?? 'triage helper', 'plan-review', plain(review.note), planOutcome(review));
  // The first two are written to the mission's additions in the same call, so with the same time. An answer is repeated as
  // "OWNER_ANSWER <question> (<day>): <answer>"; one that a later answer replaced is only there, so it stays.
  const answers = map(queue?.resolutions);
  const answered = (text) => {
    const m = /^OWNER_ANSWER (\S+) \([\d-]+\): (.+)$/.exec(plain(text));
    return Boolean(m) && plain(answers[m[1]]?.answer) === m[2];
  };
  const repeats = (b) =>
    (review && b.time === review.at && /^PLAN REVIEW /.test(b.text)) ||
    (/^TRIAGE /.test(b.text) && verdicts.some((r) => r.at === b.time)) ||
    answered(b.text);
  for (const b of list(task.bonus)) if (!repeats(b)) add(b.time, null, 'addition', plain(b.text));

  // ---- The review items ----
  for (const x of list(task.review_items)) {
    const who = `${plain(x.reviewer) || 'reviewer'}${plain(x.client) ? ` (${plain(x.client)})` : ''}`;
    const text = `${plain(x.severity) || '?'}${place(x.file, x.line)}: ${plain(x.text)}`;
    add(x.added, who, 'finding', text, x.status === 'closed' ? closedAs(x.disposition, x) : 'open');
    for (const r of list(x.reopened)) {
      const key = plain(x.key) || 'the finding';
      if (iso(r.closed)) add(r.closed, null, 'closed', key, closedAs(r.was));
      add(r.at, who, 'reopened', `${key} opened again: ${Number.isInteger(r.round) ? `review round ${r.round}` : 'a later review'} found it once more`);
    }
  }

  // ---- The questions and their answers ----
  const waits = new Set((Array.isArray(task.waiting_on) ? task.waiting_on : []).map(String));
  const mine = ([qid, x]) => isObj(x) && (waits.has(qid) || qid.startsWith(`${id}.`));
  const resolved = new Set(Array.isArray(queue?.resolved) ? queue.resolved : []);
  for (const [qid, x] of Object.entries(map(queue?.question)).filter(mine))
    add(x.added_at, plain(x.track) || plain(x.source), 'question', `${plain(qid)}: ${plain(x.text)}`, isObj(answers[qid]) || resolved.has(qid) ? 'answered' : 'open');
  for (const [qid, r] of Object.entries(answers).filter(mine))
    add(r.time, person(r.by), 'answer', `${plain(qid)}: ${plain(r.answer) || 'marked as answered, without a text'}`);

  // ---- The fix rounds ----
  for (const r of list(task.resumed)) {
    const from = (Array.isArray(r.from) ? r.from : []).map(plain).filter(Boolean).join(', ');
    const name = `${r.reason === 'context' ? 'Fresh context' : 'Fix'} round${Number.isInteger(r.round) ? ` ${r.round}` : ''}`;
    const why = `${plain(r.cause) ? `, cause ${plain(r.cause)}` : ''}${isObj(r.severity) ? ` (${counts(r.severity)})` : ''}`;
    const said = plain(r.answer) ? `answer${person(r.by) ? ` from ${person(r.by)}` : ''}: ${plain(r.answer)}` : null;
    add(r.time, from || person(r.by), 'fix-round', `${name}${why}`, said);
  }

  // ---- The reviews by another client, run by hand ----
  const imports = list(task.xreview?.imports).map((i) => ({ ...i, ids: Array.isArray(i.ids) ? i.ids : [] }));
  if (imports.length) {
    const XR = require('./xreview.js');
    let rows = null;
    try {
      rows = readFindings();
    } catch {
      rows = null; // error-ignored: said on each import below
    }
    const run = XR.runs([{ id, xreview: { imports } }], rows ?? [])[0];
    const found = new Map(run.findings.map((f) => [f.id, f]));
    for (const i of run.imports) {
      const who = plain(i.source);
      const n = `${i.ids.length} ${i.ids.length === 1 ? 'finding' : 'findings'}`;
      const missing = i.ids.length - i.count;
      if (!rows) add(i.time, who, 'outside-review', n, 'the finding log could not be read');
      else add(i.time, who, 'outside-review', `${n} (${counts(i.severity)})`, missing ? `${missing} not in the finding log` : null);
      for (const f of i.ids.map((x) => found.get(x)).filter(Boolean))
        add(i.time, who, 'finding', `${plain(f.id)} ${plain(f.severity) || '?'}${place(f.file, f.line)}: ${plain(f.excerpt)}`, plain(f.verdict) || 'no verdict yet');
    }
  }

  // Stable: entries that share a time keep the order above, and one without a time stands first.
  // Every time is from toISOString, so the text order is the time order.
  const key = (e) => e.time ?? '';
  entries.sort((a, b) => (key(a) === key(b) ? 0 : key(a) < key(b) ? -1 : 1));
  return { id, entries };
}

/** The terminal lines for `ravenseat info <id> --discussion`: a header, then each entry with its outcome under it. */
function discussionLines(d, { now = Date.now() } = {}) {
  const id = plain(d?.id) || 'the task';
  if (!d?.entries?.length) return [`Discussion of ${id}: nothing recorded yet.`];
  const { whenText } = require('./awaySummary.js');
  const n = d.entries.length;
  const lines = [`Discussion of ${id}: ${n} ${n === 1 ? 'entry' : 'entries'}`];
  for (const e of d.entries) {
    const t = Date.parse(e.time ?? '');
    const when = Number.isFinite(t) ? whenText(t, now) : 'time unknown';
    lines.push(`  ${when.padEnd(16)} ${e.kind.replace('-', ' ')}${e.who ? `, ${e.who}` : ''}`);
    if (e.text) lines.push(`      ${cut(e.text)}`);
    if (e.outcome) lines.push(`      -> ${cut(e.outcome)}`);
  }
  if (d.entries.some((e) => [e.text, e.outcome].some((s) => s?.length > CUT))) lines.push(`Long texts are cut. All of it: ravenseat info ${id} --discussion --json`);
  return lines;
}

module.exports = { CUT, taskDiscussion, discussionLines };
