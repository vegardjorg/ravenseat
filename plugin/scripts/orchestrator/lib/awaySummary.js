// =============================================================
// awaySummary.js: "Since you left", one pure join of the queue and the time log into a few numbers and a short ordered
// event list for a window (roadmap 3e, AW-1; plans/borte-flate-vurdering-2026-11-21.md).
//
// Why: the pieces of "what happened while I was away" sat in queue.json (merges, fix rounds, blockers, questions,
// answers), the time log (gate runs, base verdicts, pushes, CI, session cost, queue start and idle) and their archives,
// and nothing joined them. The board's Decisions band, `ravenseat since` and Claude's answer to "what happened while I
// was away?" all call this one function, so the three never disagree (the J8 rule: one text, one set of numbers).
//
// THE WINDOW (resolveWindow): since last seen (the default), the last 24 hours or the last 7 days. Last seen is the
// server-side mark in <dataFolder>/seen.json (lib/seenMark.js). A missing mark, one in the future or one older than 7
// days falls back to 24 hours, and the answer says so in `note`. `from` (ms) is an explicit start the board passes to
// keep the window it opened with for the whole visit (the mark moves while the owner reads); it counts only inside 7 days.
//
// THE NUMBERS (on the same rules as lib/eventStatistics.js, so the Statistics tab never disagrees):
//   merged     tasks done in the window (not external ones)
//   recovered  autonomy.corrected.without_owner: fix rounds, red done commands and base fix tasks on tasks done in the
//              window that ended green with no owner action on the task
//   blocked    tasks open now with an open stuck blocker (queueLogic.STUCK_BLOCK_CODES; a dependency is normal waiting)
//   waiting    what waits on the owner now; the caller passes the Decisions count (null: not read)
//   spend_usd  the main sessions' cost growth in the window (sessionCosts; the session total includes the agents it
//              started, as far as Claude Code reports it); null without session rows
//   longest_stretch_h  the longest time work ran with no owner action (longestStretch)
//
// THE EVENTS (newest first; all of them, or at most `max` and `more` = the rest. The board gets all and shows 10 a kind): ids, kinds, codes, counts and times only, the same rule
// as the time log (lib/guardLog.js): never a question's text, an answer, a note or anything an agent wrote. Failures
// carry `fail: true`, so a view can show them first-class (a red gate is a row, not a footnote). Kinds:
//   queue-start, queue-idle (AW-5 rows), started, merged (queue.json), gate-red (a track's red gate run), fix-round,
//   base-red, conflict, push, ci-red, ci (time log rows; one per commit, its last verdict: ci-red only for a red one, ci
//   for infrastructure trouble, a time-out, no run or an unknown verdict), blocked (a stuck blocker opened), question
//   (added_at), answered (resolutions).
//
// THE DIGEST (FL-3, digestGroups/digestLines): what waits on the owner, grouped by what they must do and numbered once
// across the groups; `ravenseat since` prints it where the "Waiting on you" line was.
//
// Tested in lib/__tests__/awaySummary.test.ts.
// =============================================================
'use strict';

const ES = require('./eventStatistics.js');
const L = require('./queueLogic.js');

const H = 3_600_000;
const DAY = 24 * H;
/** The window choices, in the order the board and `ravenseat since --window` offer them. */
const WINDOWS = Object.freeze(['last-seen', '24h', '7d']);
/** The span of the fixed windows. */
const SPAN = Object.freeze({ '24h': DAY, '7d': 7 * DAY });
/** A seen mark older than this falls back to 24 hours. */
const SEEN_MAX_MS = 7 * DAY;
/** The `by` values that mean the owner (as eventStatistics). */
const OWNER_BY = new Set(['owner', 'theBoard']);

const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const round1 = (x) => Math.round(x * 10) / 10;
const round2 = (x) => Math.round(x * 100) / 100;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The window to show.
 * @param {{ choice?: string, seen?: { at?: string }|null, from?: number|null, now?: number }} o
 * @returns {{ choice: string, used: string, from: number, to: number, note: string|null }}
 *   choice = what was asked (unknown = last-seen), used = what the window is (a fallback says why in note)
 */
function resolveWindow({ choice = 'last-seen', seen = null, from = null, now = Date.now() } = {}) {
  const want = WINDOWS.includes(choice) ? choice : 'last-seen';
  if (want !== 'last-seen') return { choice: want, used: want, from: now - SPAN[want], to: now, note: null };
  const fallback = (note) => ({ choice: want, used: '24h', from: now - DAY, to: now, note });
  const inside = (ms) => num(ms) != null && ms <= now && now - ms <= SEEN_MAX_MS;
  if (num(from) != null) return inside(from) ? { choice: want, used: 'last-seen', from, to: now, note: null } : fallback('the start is older than 7 days, showing the last 24 hours');
  const mark = Date.parse(seen?.at ?? '');
  if (!Number.isFinite(mark)) return fallback('no seen mark yet, showing the last 24 hours');
  if (mark > now) return fallback('the seen mark is in the future, showing the last 24 hours');
  if (!inside(mark)) return fallback('last seen over 7 days ago, showing the last 24 hours');
  return { choice: want, used: 'last-seen', from: mark, to: now, note: null };
}

/** "9 h 30 min", "45 min", "2 days 3 h". */
function durationText(ms) {
  const min = Math.max(0, Math.round(ms / 60_000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h < 24) return m ? `${h} h ${m} min` : `${h} h`;
  const d = Math.floor(h / 24);
  const rest = h % 24;
  return rest ? `${plural(d, 'day')} ${rest} h` : plural(d, 'day');
}

/** HH:MM in local time. */
function clock(ms) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** "21:40", "21:40 yesterday" or "21:40 on 17 Nov", seen from `to`. */
function whenText(ms, to) {
  const day = (x) => {
    const d = new Date(x);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  };
  const days = Math.round((day(to) - day(ms)) / DAY);
  if (days <= 0) return clock(ms);
  if (days === 1) return `${clock(ms)} yesterday`;
  const d = new Date(ms);
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()];
  return `${clock(ms)} on ${d.getDate()} ${month}`;
}

/** The window in words: "since 21:40 yesterday (9 h 20 min)", "last 24 hours", "last 7 days". */
function windowText(w) {
  if (w.used === '24h') return 'last 24 hours';
  if (w.used === '7d') return 'last 7 days';
  return `since ${whenText(w.from, w.to)} (${durationText(w.to - w.from)})`;
}

/** The event of each ciWatch verdict that is not green (cli/ciWatch.mjs logs a code failure as 'check'). */
const CI_RED_EVENT = Object.freeze({ kind: 'ci-red', text: 'CI red', fail: true });
const CI_EVENT = Object.freeze({
  check: CI_RED_EVENT,
  red: CI_RED_EVENT,
  infra: Object.freeze({ kind: 'ci', text: 'CI infrastructure trouble', fail: true }),
  timeout: Object.freeze({ kind: 'ci', text: 'CI watch timed out', fail: true }),
  none: Object.freeze({ kind: 'ci', text: 'CI had no run', fail: false }),
});
const CI_UNKNOWN = Object.freeze({ kind: 'ci', text: 'CI verdict unknown', fail: false });

/** The events in the window (all of them, unsorted). */
function collectEvents(queue, rows, from, to) {
  const out = [];
  const inWindow = (iso) => {
    const t = Date.parse(iso ?? '');
    return Number.isFinite(t) && t >= from && t <= to ? t : null;
  };
  const add = (iso, kind, task, text, extra = {}) => {
    const t = inWindow(iso);
    if (t == null) return;
    out.push({ time: new Date(t).toISOString(), kind, task: task ?? null, fail: extra.fail === true, text, ...(extra.ref ? { ref: extra.ref } : {}) });
  };
  const tasks = (Array.isArray(queue?.tasks) ? queue.tasks : []).filter((o) => o && typeof o === 'object' && o.external !== true);
  const stuck = new Set(L.STUCK_BLOCK_CODES);
  for (const o of tasks) {
    const id = String(o.id ?? '');
    if (!id) continue;
    add(o.started, 'started', id, `${id} started`);
    if (o.status === 'done') add(o.done, 'merged', id, `${id} merged`);
    for (const b of Array.isArray(o.blocks) ? o.blocks : [])
      if (b && stuck.has(b.code)) add(b.from, 'blocked', id, `${id} blocked: ${b.code}`, { fail: true });
  }
  // A question is shown by its id and the task waiting on it, never by its text.
  const waitingFor = (qid) => tasks.find((o) => Array.isArray(o.waiting_on) && o.waiting_on.includes(qid))?.id ?? null;
  for (const [qid, q] of Object.entries(queue?.question ?? {})) {
    const task = waitingFor(qid);
    add(q?.added_at, 'question', task, `Question ${qid}${task ? ` for ${task}` : ''}`, { ref: qid });
  }
  for (const [qid, r] of Object.entries(queue?.resolutions ?? {}))
    add(r?.time, 'answered', null, `${qid} answered${OWNER_BY.has(String(r?.by ?? '')) ? ' by you' : ''}`, { ref: qid });
  // One CI event per commit: its last row in the window (a tie: the later one in the log), as the board's CI pass rate
  // (queue-board/data/statistics.mjs ciPassRate). A row without a commit stands on its own.
  const lastCi = new Map();
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || typeof r !== 'object') continue;
    switch (r.event) {
      case 'queue-start':
        add(r.time, 'queue-start', null, `Queue started${r.command ? ` (${r.command})` : ''}`);
        break;
      case 'queue-idle':
        add(r.time, 'queue-idle', null, num(r.duration_s) != null ? `Queue went idle after ${durationText(r.duration_s * 1000)}` : 'Queue went idle');
        break;
      case 'gate': {
        if (r.ok !== false || !r.track) break;
        const failed = Array.isArray(r.failed) ? r.failed.map(String) : [];
        // NOT RUN (gates.mjs, GT-1): a track's own run that ran nothing and had nothing red is no event, never a red gate.
        if (!failed.length && Array.isArray(r.not_run) && r.not_run.length) break;
        const what = failed.length ? `: ${failed[0]}${failed.length > 1 ? ` +${failed.length - 1}` : ''}` : '';
        add(r.time, 'gate-red', r.track, `${r.track} ${r.kind ? `${r.kind} ` : ''}gate red${what}`, { fail: true });
        break;
      }
      case 'fixRound':
        add(r.time, 'fix-round', r.task, `${r.task} ${r.reason === 'context' ? 'fresh context' : 'fix'} round${Number.isInteger(r.round) ? ` ${r.round}` : ''}`);
        break;
      case 'baseGate':
        if (r.ok === false) add(r.time, 'base-red', r.made_red_by ?? null, `Base red${r.made_red_by ? ` after ${r.made_red_by}` : ''}`, { fail: true });
        break;
      case 'mergeConflict':
        add(r.time, 'conflict', r.task, r.guard ? `${r.task} stopped by the merge guard` : `${r.task} merge conflict${Number.isInteger(r.files) ? ` in ${plural(r.files, 'file')}` : ''}`, { fail: true });
        break;
      case 'push': {
        const n = Number(r.task_count) || 0;
        add(r.time, 'push', null, `Pushed ${plural(n, 'task')}${r.branch ? ` to ${r.branch}` : ''}`);
        break;
      }
      case 'ciWatch': {
        const t = inWindow(r.time);
        if (t == null) break;
        const key = r.sha || Symbol('no sha');
        if (!(lastCi.get(key)?.t > t)) lastCi.set(key, { t, r });
        break;
      }
      default:
        break;
    }
  }
  for (const { r } of lastCi.values()) {
    if (r.verdict === 'green') continue;
    const { kind, text, fail } = (Object.hasOwn(CI_EVENT, String(r.verdict)) && CI_EVENT[r.verdict]) || CI_UNKNOWN;
    add(r.time, kind, r.task ?? null, `${text}${r.sha ? ` on ${String(r.sha).slice(0, 7)}` : ''}`, { fail });
  }
  return out;
}

/**
 * The summary for a window (see the header).
 * @param {{ queue: object, rows: object[], from: number, to: number, waiting?: number|null, max?: number }} o
 *   queue with its archive (queueArchive.withArchive), rows = the time log rows (with its archives)
 */
function awaySummary({ queue, rows, from, to, waiting = null, max = Infinity }) {
  const q = queue && typeof queue === 'object' ? queue : { tasks: [] };
  const tasks = (Array.isArray(q.tasks) ? q.tasks : []).filter((o) => o && typeof o === 'object');
  const safe = { ...q, tasks };
  const inWindow = (iso) => {
    const t = Date.parse(iso ?? '');
    return Number.isFinite(t) && t >= from && t <= to;
  };
  const merged = tasks.filter((o) => o.external !== true && o.status === 'done' && inWindow(o.done)).length;
  let recovered = 0;
  let stretch = 0;
  try {
    recovered = ES.autonomyStatistics(safe, [], { misses: [], interventions: 0 }, { from, to }).corrected.without_owner;
    stretch = ES.longestStretch(safe, { from, to });
  } catch {
    /* an odd queue: the numbers stay 0, the list still shows */
  }
  const stuck = new Set(L.STUCK_BLOCK_CODES);
  const blocked = tasks.filter((o) => !['done', 'cancelled'].includes(o.status) && stuck.has(L.openBlockOf(o)?.code)).length;
  const sessions = ES.sessionCosts(Array.isArray(rows) ? rows.filter((r) => r && typeof r === 'object') : [], { from, to });
  const all = collectEvents(safe, rows, from, to).sort((a, b) => b.time.localeCompare(a.time) || a.kind.localeCompare(b.kind));
  const keep = Math.max(0, Math.floor(max));
  return {
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    counts: {
      merged,
      recovered,
      blocked,
      waiting: num(waiting),
      spend_usd: sessions.length ? round2(sessions.reduce((s, x) => s + x.usd, 0)) : null,
      longest_stretch_h: round1(stretch / H),
    },
    events: all.slice(0, keep),
    total_events: all.length,
    more: Math.max(0, all.length - keep),
    empty: all.length === 0,
  };
}

/**
 * The terminal text for `ravenseat since`: the window line, four parts (Done, Stuck, Waiting on you, Spend) of one
 * line each, and the event list. A part that could not be read says `not read: <what> -> <why>` instead of a zero.
 */
function summaryLines(s, w, { ravenseat = 'ravenseat', groups = null } = {}) {
  const lines = [];
  const note = w.note ? ` (${w.note})` : '';
  // FL-3: with groups, the grouped digest stands where the "Waiting on you" line was.
  const digest = Array.isArray(groups) ? digestLines(groups) : [];
  if (s.empty) {
    lines.push(`Nothing ran since ${whenText(w.from, w.to)}.${note}`);
    if (digest.length) lines.push(...digest);
    else if (s.counts.waiting) lines.push(`Waiting on you: ${s.counts.waiting} (${ravenseat} decide)`);
    return lines;
  }
  const c = s.counts;
  lines.push(`Since you left: ${windowText(w)}${note}`);
  lines.push(`Done: ${c.merged} merged, ${c.recovered} recovered without you, longest stretch without you ${c.longest_stretch_h} h`);
  lines.push(`Stuck: ${c.blocked} blocked now`);
  if (digest.length) lines.push(...digest);
  else lines.push(c.waiting == null ? 'not read: waiting on you -> the decision list could not be built' : `Waiting on you: ${c.waiting}${c.waiting ? ` (${ravenseat} decide)` : ''}`);
  lines.push(c.spend_usd == null ? 'not read: spend -> no session cost rows in the window' : `Spend: $${c.spend_usd.toFixed(2)} (main sessions with their agents)`);
  lines.push('', 'Events, newest first:');
  for (const e of s.events) lines.push(`  ${whenText(Date.parse(e.time), w.to).padEnd(16)} ${e.fail ? 'x' : '-'} ${e.text}`);
  if (s.more) lines.push(`  ... and ${plural(s.more, 'older event')} (--json lists them all with --max)`);
  return lines;
}

// ---- The grouped digest (FL-3) --------------------------------------------------------------------------------------
// Why: back after hours away, the owner got a long ungrouped catch-up. They want what waits grouped by what they must
// do, with numbers they can answer by ("1, 3 as recommended"). Friction: none; it replaces the one "Waiting on you: N"
// line with a few lines per item and saves the owner a `decide` call. Always on (report.groupQuestions retired).

/** The groups, in the order they are shown. */
const DIGEST_GROUPS = Object.freeze([
  Object.freeze({ key: 'decide', title: 'Decide before build' }),
  Object.freeze({ key: 'do', title: 'You must do yourself' }),
  Object.freeze({ key: 'release', title: 'Before release' }),
  Object.freeze({ key: 'batch', title: 'Small findings to batch' }),
  Object.freeze({ key: 'ops', title: 'Operations' }),
]);
const GROUP_KEYS = new Set(DIGEST_GROUPS.map((g) => g.key));

/**
 * The group of a decision item (cli/decide.mjs decisionJson): an explicit `kind` on the owner question when it names a
 * group, otherwise from what the item is: a plain question or a proposed task = decide; an owner task, a condition, a
 * lawyer's word or a QA check = do yourself; stuck work = operations.
 */
function groupOf(x, explicit) {
  if (GROUP_KEYS.has(explicit)) return explicit;
  if (x.verb === 'approve') return 'decide';
  if (x.verb === 'decide') return (x.kind ?? 'question') === 'question' ? 'decide' : 'do';
  if (x.verb === 'check') return 'do';
  return 'ops';
}

/**
 * What waits, grouped and numbered 1..n once across the groups (in group order, each group in the order given).
 * @param {{ items?: object[], extra?: { group: string, id: string, text: string }[], kinds?: Record<string, string> }} o
 *   items = decide's items (most impact first), extra = items that are no decision (a held push, the batch queue),
 *   kinds = the `kind` field of owner questions by id
 * @returns {{ key: string, title: string, items: { nr: number, id: string, text: string, recommendation: string|null }[] }[]}
 */
function digestGroups({ items = [], extra = [], kinds = {} } = {}) {
  const by = new Map(DIGEST_GROUPS.map((g) => [g.key, []]));
  for (const x of items) {
    const rec = x.recommendation ?? (x.options ?? []).find((o) => o.recommended)?.label ?? null;
    const plain = x.verb === 'decide' && (x.kind ?? 'question') === 'question';
    const text = plain || !x.kindName ? String(x.title ?? x.id) : `${x.kindName}: ${x.title ?? x.id}`;
    by.get(groupOf(x, kinds?.[x.id])).push({ id: String(x.id), text, recommendation: rec });
  }
  for (const e of extra) if (by.has(e.group)) by.get(e.group).push({ id: String(e.id), text: String(e.text), recommendation: null });
  let nr = 0;
  return DIGEST_GROUPS.filter((g) => by.get(g.key).length).map((g) => ({
    key: g.key,
    title: g.title,
    items: by.get(g.key).map((i) => ({ nr: ++nr, ...i })),
  }));
}

/** The digest as text lines (nothing when nothing waits). */
function digestLines(groups) {
  const n = groups.reduce((s, g) => s + g.items.length, 0);
  if (!n) return [];
  const lines = [`Waiting on you: ${n}, grouped by what you do`];
  for (const g of groups) {
    lines.push(g.title);
    for (const i of g.items) lines.push(`  ${i.nr}. [${i.id}] ${i.text}${i.recommendation ? ` (recommended: ${i.recommendation})` : ''}`);
  }
  lines.push('Answer by number, for example "1, 3 as recommended"; each number is the [id] after it.');
  return lines;
}

module.exports = { DIGEST_GROUPS, digestGroups, digestLines, WINDOWS, SEEN_MAX_MS, resolveWindow, durationText, whenText, windowText, collectEvents, awaySummary, summaryLines };
