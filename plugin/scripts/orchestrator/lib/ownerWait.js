// =============================================================
// ownerWait.js: what counts as an owner action for `ravenseat wait`, and the heartbeat the board reads.
//
// Why: the orchestrator only runs when an agent finishes or the owner types in the session. When everything waits on the
// owner, an answer given on the board sits unseen. `ravenseat wait` (cli/wait.mjs) runs with run_in_background and exits when
// the owner acts, and Claude Code starts a new turn when a background command exits.
//
// Where an owner action is recorded. Only some writes go through the changelog (queue.changelog, lib/logic/edit.js:
// edit, edit-many, cancel, rank, park, continue, project, classify, focus clean, with `by` from --by and `undone.by`
// on an undo). resolve, approve, qa ok, qa deviation and add do not log there; they leave fields instead. So an owner
// action is any of these, compared with the snapshot the last waiter ended with, or one taken when the waiter starts when
// there is none (startBase; never a clock comparison):
//   - a changelog entry with nr above the start point and `by` owner or theBoard (the action is the entry's action),
//   - a changelog entry undone by owner or theBoard since the start (undo),
//   - a resolution (`resolutions.<q>`) with a new time and `by` owner or theBoard (resolve; the board passes --by owner),
//   - a task with a new `approved` time that the auto-accept did not set (approve; only the owner approves by hand),
//   - a task with a new `qa_ok` time, not `qa_ok_by: "auto"` (qa ok),
//   - a task with a new QA deviation note (qa fail; the fix task it adds is not listed again as an add),
//   - a new task with `added_by` owner or theBoard (add).
// `ravenseat set` writes no `by` and is not detected. Agent and orchestrator writes (by a task id, "ravenseat", or no --by) do not
// count. Only ids are returned, never answer or note text.
//
// The reminder line (IN-9 #61): waitingOnYouLine gives "N waiting on you: <ids>" for the open owner questions, which
// `orchestrator pulse` and `receive` print so the orchestrator repeats it in the chat instead of asking in a blocking
// dialog. Ids only, never question text. With `quiet` (OQ-QUIET) the line comes only when the set of open ids changed
// since the last print in the session, after compaction (forgetQuiet) or when asked (force).
//
// Everything here is pure (queue in, list out) apart from the heartbeat reader, which the board calls.
// Used by: cli/wait.mjs and queue-board.mjs (the "Orchestrator listening" line in "Waiting on you"); cli/orchestrator.mjs
// and cli/merge/receiveRecord.mjs (waitingOnYouLine, with quiet); hook-context.mjs and hook-after-compact.mjs (decideLine,
// inTrackSession: the decide-list reminder, one copy for both hooks; hook-after-compact.mjs also forgetQuiet).
// Tested in: lib/__tests__/ownerWait.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

/** The `by` values that mean the owner (the board writes theBoard for edits and owner for answers). */
const OWNER_BY = new Set(['owner', 'theBoard']);
/**
 * A task the owner added from a paired chat (lib/pluginInbox.js whoText). Read in added_by only: an answer from a chat is
 * stored with `by` owner, so any other `by` with this text was typed by someone.
 */
const IN_CHAT = /^owner in chat \(/;
/** The heartbeat file in the data folder, and how old a beat may be before the board stops saying "listening". */
const HEARTBEAT_FILE = 'wait-heartbeat.json';
const LISTENING_MAX_AGE_MS = 90_000;

const isOwner = (by) => OWNER_BY.has(String(by ?? '').trim());
const log = (queue) => (Array.isArray(queue?.changelog) ? queue.changelog : []);
const tasks = (queue) => (Array.isArray(queue?.tasks) ? queue.tasks : []);

/** The highest changelog number in the queue (0 when empty): the default start point. */
function lastLogNr(queue) {
  return log(queue).reduce((m, p) => Math.max(m, Number(p?.nr) || 0), 0);
}

/** When the owner last answered this task through ravenseat resume --answer --by owner, or null. */
function ownerAnswerAt(o) {
  const hit = (o?.resumed ?? []).filter((x) => x?.answered_at && isOwner(x.by)).at(-1);
  return hit?.answered_at ?? null;
}

/**
 * The state the waiter compares against: the start point in the changelog and the field values that change on an owner
 * action. `since` overrides the changelog start point (tests, or a caller that knows where it left off).
 */
function snapshot(queue, { since = null } = {}) {
  const per = (field) => Object.fromEntries(tasks(queue).map((o) => [o.id, o[field] ?? null]));
  return {
    nr: since == null ? lastLogNr(queue) : Number(since) || 0,
    undone: Object.fromEntries(log(queue).map((p) => [p.nr, p.undone?.at ?? null])),
    resolutions: Object.fromEntries(Object.entries(queue?.resolutions ?? {}).map(([q, r]) => [q, r?.time ?? null])),
    approved: per('approved'),
    qaOk: per('qa_ok'),
    qaNote: per('qa_note'),
    answers: Object.fromEntries(tasks(queue).map((o) => [o.id, ownerAnswerAt(o)])),
    ids: tasks(queue).map((o) => o.id),
  };
}

/** The members of a snapshot that map an id to a value. */
const BASE_MAPS = ['undone', 'resolutions', 'approved', 'qaOk', 'qaNote', 'answers'];
const isMap = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);

/**
 * The snapshot a waiter starts from: the one the last waiter ended with (`saved`), so an owner action given while the
 * session worked between the two counts, and one that waiter said never does. An answer the session recorded from the
 * chat (`owner_said` without `via`: a board answer has none) is known to it and does not count. A missing or broken
 * `saved`, or one whose changelog is longer than the queue's, gives the queue as it is now. `since`: as in snapshot.
 */
function startBase(queue, saved, { since = null } = {}) {
  const now = snapshot(queue, { since });
  const whole = isMap(saved) && Number.isFinite(saved.nr) && Array.isArray(saved.ids) && BASE_MAPS.every((k) => isMap(saved[k]));
  if (!whole || saved.nr > lastLogNr(queue)) return now;
  const resolutions = { ...saved.resolutions };
  for (const [q, r] of Object.entries(queue?.resolutions ?? {})) if (r?.owner_said && !r.via) resolutions[q] = r.time ?? null;
  return { ...saved, nr: since == null ? saved.nr : now.nr, resolutions };
}

/** The ids a changelog entry touched: task ids, "project <pid>", or "focus". */
function entryIds(entry) {
  const out = [];
  for (const e of entry?.changes ?? []) {
    const who = e?.id != null ? String(e.id) : e?.pid != null ? `project ${e.pid}` : e?.focus ? 'focus' : null;
    if (who && !out.includes(who)) out.push(who);
  }
  return out;
}

/**
 * The owner actions in `queue` since the snapshot `base`, in a stable order: [{ action, id }], each pair once.
 * @returns {{ action: string, id: string }[]}
 */
function ownerActions(queue, base) {
  const out = [];
  const push = (action, id) => {
    if (!out.some((x) => x.action === action && x.id === id)) out.push({ action, id: String(id) });
  };
  for (const entry of log(queue)) {
    if (Number(entry?.nr) > base.nr && isOwner(entry.by))
      for (const id of entryIds(entry)) push(String(entry.action ?? 'edit'), id);
    if (entry?.undone && isOwner(entry.undone.by) && entry.undone.at !== (base.undone[entry.nr] ?? null))
      for (const id of entryIds(entry)) push('undo', id);
  }
  for (const [q, r] of Object.entries(queue?.resolutions ?? {}))
    if (r?.time && r.time !== (base.resolutions[q] ?? null) && isOwner(r.by)) push('resolve', q);
  // The auto-accept approves through the same path; its log (auto_accepted) tells those apart.
  const auto = new Set((queue?.auto_accepted ?? []).map((x) => `${x?.id} ${x?.at}`));
  const known = new Set(base.ids);
  const byPlugin = (by) => String(by ?? '').startsWith('hook:'); // a plugin acts as hook:<plugin> (lib/pluginActions.js)
  for (const o of tasks(queue)) {
    if (o.approved && o.approved !== (base.approved[o.id] ?? null) && !auto.has(`${o.id} ${o.approved}`) && !byPlugin(o.approved_by))
      push('approve', o.id);
    if (o.qa_ok && o.qa_ok !== (base.qaOk[o.id] ?? null) && o.qa_ok_by !== 'auto' && !byPlugin(o.qa_ok_by)) push('qa ok', o.id);
    if (o.qa_status === 'deviation' && o.qa_note && o.qa_note !== (base.qaNote[o.id] ?? null)) push('qa fail', o.id);
    if (!known.has(o.id) && (isOwner(o.added_by) || IN_CHAT.test(String(o.added_by ?? ''))) &&!o.qa_original) push('add', o.id);
    // The board answers a track with ravenseat resume: the round is ready, and only the orchestrator can start its agent.
    const answered = ownerAnswerAt(o);
    if (answered && answered !== (base.answers?.[o.id] ?? null)) push('answer', o.id);
  }
  return out;
}

/** What a track check found, as stable keys: a new round of the same task is a new key. */
function trackKeys(noAgent, silent) {
  return [
    ...(noAgent ?? []).map((x) => `no-agent ${x.id}${x.prepared ? ` r${x.round}` : ''}`),
    ...(silent ?? []).map((x) => `silent ${x.id}`),
  ];
}

/** The one line for the keys that are new: "TRACKS NEED A LOOK: no-agent G1, G7 r1; silent G3". */
function tracksLine(keys) {
  const groups = new Map();
  for (const k of keys) {
    const [kind, ...rest] = k.split(' ');
    groups.set(kind, [...(groups.get(kind) ?? []), rest.join(' ')]);
  }
  return `TRACKS NEED A LOOK: ${[...groups].map(([kind, ids]) => `${kind} ${ids.join(', ')}`).join('; ')}`;
}

/** The one line the waiter prints: "OWNER ACTED: resolve Q12, Q14; approve T-40" (ids only). */
function actedLine(actions) {
  const groups = new Map();
  for (const { action, id } of actions) groups.set(action, [...(groups.get(action) ?? []), id]);
  return `OWNER ACTED: ${[...groups].map(([action, ids]) => `${action} ${ids.join(', ')}`).join('; ')}`;
}

/** Is the process with this pid alive? (EPERM = it exists but belongs to someone else.) */
function pidAlive(pid) {
  return require('./pidIdentity.js').pidAlive(pid); // the one bare pid check (GL-2)
}

/**
 * The board's indicator: { listening, beatAt } from <folder>/wait-heartbeat.json. Listening when the last beat is
 * under LISTENING_MAX_AGE_MS old. A missing or broken file means not listening; this never throws.
 */
function heartbeatState(folder, now = Date.now()) {
  try {
    const h = JSON.parse(fs.readFileSync(path.join(folder, HEARTBEAT_FILE), 'utf8'));
    const at = Date.parse(h?.beatAt);
    return { listening: Number.isFinite(at) && now - at < LISTENING_MAX_AGE_MS, beatAt: h?.beatAt ?? null };
  } catch {
    return { listening: false, beatAt: null };
  }
}

/**
 * "N waiting on you: <ids>" for the open owner questions (oldest first), or null when none is open.
 * Open is what the Statistics tab counts (statisticsSections.openQuestions: registered or waited on, not resolved, a
 * checkpoint whose stage is not done left out), so the line and the board never disagree.
 * Friction: one line in the output of pulse and receive, only while a question is open; it stops nothing and costs no
 * tokens beyond the line itself, so it has no setting. Default: on, since a decision nobody is reminded of holds tasks.
 * Past `max` ids the rest is a count.
 *
 * The reminder ladder (IN-20 FL-1): a question is shown in full once (again after compaction, on new facts or when the
 * owner asks); later rounds give only this reminder. Under the first line comes a numbered item per shown id
 * (OQ-LINE-REC): `  <n>. <id> <short title>: Recommend: <X>`, or `: no recommendation, see ravenseat decide` for one
 * without, so each item carries its own recommendation. The numbers belong to this reminder only; `ravenseat decide`
 * numbers its own list (most impact first), so answers by position go through decide's list. When every open question
 * has a recommendation, the first line ends with the answer the owner can type: `, I recommend "as recommended"`. `reminder` is ownerQuestions.reminder: ladder (default) and full print the line (full only changes what the
 * orchestrator repeats in the chat, a rule in CLAUDE.queue.md), off gives null. Friction: none; one line, no tokens
 * beyond it, and it never stops work, so the default is on.
 */
const REMINDERS = ['ladder', 'full', 'off'];
const RECOMMEND_MAX = 80;
const TITLE_MAX = 60;
/**
 * @param {object} queue
 * @param {{ max?: number, reminder?: string, quiet?: QuietOptions|null }} [o]  quiet: print only when the open set
 *   changed (see quietSays); without it, or with reminder "full", the line comes every time.
 */
function waitingOnYouLine(queue, { max = 10, reminder = 'ladder', quiet = null } = {}) {
  if (reminder === 'off') return null;
  // Lazy: statisticsSections pulls in queueLogic, which wait.mjs and the board's heartbeat reader do not need.
  const open = require('./statisticsSections.js').openQuestions(queue);
  const ids = [...open]
    .sort((x, y) => (x.since ?? Infinity) - (y.since ?? Infinity) || String(x.id).localeCompare(String(y.id)))
    .map((x) => x.id);
  // The quiet check sees the empty set too, so the line comes again when questions open after none were open.
  if (quiet && reminder !== 'full' && !quietSays(ids, quiet)) return null;
  if (!ids.length) return null;
  const shownIds = ids.slice(0, max);
  const line = `${ids.length} waiting on you: ${shownIds.join(', ')}${ids.length > max ? ` (+${ids.length - max} more)` : ''}`;
  const recs = ids.map((id) => oneLine(queue?.question?.[id]?.recommendation));
  // The typed answer only when every open one has a recommendation; otherwise the owner must look at the one without.
  const head = recs.every(Boolean) ? `${line}, I recommend "as recommended"` : line;
  // OQ-LINE-REC (HMS chat style review): one numbered item per shown id, with its own recommendation or a plain "none".
  const items = shownIds.map((id, i) => {
    const title = cut(questionTitle(queue, id), TITLE_MAX);
    const rec = recs[i] ? `Recommend: ${cut(recs[i], RECOMMEND_MAX)}` : 'no recommendation, see ravenseat decide';
    return `  ${i + 1}. ${id}${title ? ` ${title}` : ''}: ${rec}`;
  });
  return [head, ...items].join('\n');
}

/** Whitespace folded to single spaces, trimmed; '' for null. */
function oneLine(s) {
  return String(s ?? '').replace(/\s+/g, ' ').trim();
}

/** `s` cut to `n` characters with an ellipsis. */
function cut(s, n) {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

/**
 * The short title of an open item: the question's title, else its text, else the title of the first open task that
 * waits on it (a waiting_on id without a question row), else ''.
 */
function questionTitle(queue, id) {
  const q = queue?.question?.[id];
  const own = oneLine(q?.title) || oneLine(q?.text);
  if (own) return own;
  const t = (queue?.tasks ?? []).find((x) => x && x.status !== 'done' && x.status !== 'cancelled' && (x.waiting_on ?? []).includes(id));
  return oneLine(t?.title);
}

// ---- The quiet reminder (OQ-QUIET) ---------------------------------------------------------------------------------
// Why: the same "7 waiting on you: ..." line came on 13 pulses in a row, and the orchestrator repeated it in the chat
// each time (the HMS chat style review, 10.12: HMS names open items only in substantive messages). With `quiet`,
// waitingOnYouLine prints the line only when the set of open ids differs from the one last printed in this session.
// It comes again after compaction (hook-after-compact.mjs calls forgetQuiet for the compacted session only) and when asked (`force`; `ravenseat decide`
// always shows the full list). ownerQuestions.reminder "full" keeps the line every round, "off" gives none.
// The session is the orchestrator cursor's pulse name and bound session id (<dataFolder>/orchestrator.json), unless the
// caller names one, so pulse and receive share one record. The state (<dataFolder>/waiting-line.json, family
// waiting-line): { lines: { "<kind> <session>": { ids: [sorted], at } } }, the QUIET_KEEP newest records kept.
// Fail open: no family row yet, a broken file or a failed write all print the line (a repeated line costs one line, a
// hidden one can hold tasks). Friction: none; one small write when the set changes, nothing on a quiet round.
/** @typedef {{ folder?: string, file?: string, session?: string|null, kind?: string, force?: boolean, now?: number }} QuietOptions */
const QUIET_KEEP = 20;

/** The quiet state's file in the data folder, or null when the register has no waiting-line row (then every round prints). */
function quietFile(folder) {
  try {
    if (!folder) return null;
    return path.join(folder, require('./store/families.js').family('waiting-line').file);
  } catch {
    return null;
  }
}

/** The orchestrator session from the cursor: "<pulse --session name>|<bound session id>", or "-" without a cursor. */
function cursorSession(folder) {
  try {
    const c = JSON.parse(fs.readFileSync(path.join(folder, 'orchestrator.json'), 'utf8'));
    return c && typeof c === 'object' ? `${c.session ?? '-'}|${c.session_id ?? '-'}` : '-';
  } catch {
    return '-';
  }
}

/**
 * Pure: should the line for `ids` be printed under `key`, given the state? The set is compared without order. Nothing
 * open never prints; an empty set is remembered, so the same ids opening again print again. `write` is true when the
 * state changed (only when the set changed; a quiet round writes nothing).
 * @param {object|null} state  @param {{ key: string, ids: string[], force?: boolean, now?: number }} o
 * @returns {{ print: boolean, write: boolean, state: { lines: object } }}
 */
function quietStep(state, { key, ids, force = false, now = Date.now() }) {
  const raw = state && typeof state === 'object' ? state.lines : null;
  const lines = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : {};
  const set = [...new Set((ids ?? []).map(String))].sort();
  const prev = lines[key];
  const same = Array.isArray(prev?.ids)
    ? prev.ids.length === set.length && prev.ids.every((x, i) => String(x) === set[i])
    : set.length === 0;
  const print = set.length > 0 && (force || !same);
  if (same) return { print, write: false, state: { lines } };
  lines[key] = { ids: set, at: new Date(now).toISOString() };
  const keep = Object.entries(lines)
    .sort((a, b) => String(b[1]?.at ?? '').localeCompare(String(a[1]?.at ?? '')))
    .slice(0, QUIET_KEEP);
  return { print, write: true, state: { lines: Object.fromEntries(keep) } };
}

/**
 * Should the waiting line for `ids` be printed now? Reads and (when the set changed) writes the quiet state. `file`
 * overrides the family file (tests); `kind` keeps lines of other kinds apart (default "waiting"). True on any error.
 * @param {string[]} ids  @param {QuietOptions} o
 */
function quietSays(ids, o = {}) {
  try {
    const file = o.file ?? quietFile(o.folder);
    if (!file) return true;
    const session = o.session ?? cursorSession(o.folder ?? path.dirname(file));
    let state = null;
    try {
      state = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      state = null; // missing or broken: as if nothing was printed yet
    }
    const r = quietStep(state, { key: `${o.kind ?? 'waiting'} ${session}`, ids, force: o.force, now: o.now ?? Date.now() });
    // A failed write only means the next round prints again (print is already true whenever the set changed).
    if (r.write) writeJsonFile(file, r.state);
    return r.print;
  } catch {
    return true; // error-ignored: fail open, the line is printed
  }
}

/**
 * The quiet session name hook-context.mjs and hook-after-compact.mjs both use for the decide line of one Claude Code
 * session (TOKEN-17: the same key for giving and acknowledging the reminder), or null without a session id (then
 * quietSays falls back to the cursor's session).
 */
function hookQuietSession(sessionId) {
  return sessionId ? `hook|${sessionId}` : null;
}

/**
 * Pure (TOKEN-17): the state without the records of one Claude Code session. A record's key is "<kind> <session>"; it
 * belongs to session id `sid` when its session part is `sid` or ends with "|<sid>" (hook|<sid> from the hooks,
 * <pulse name>|<sid> from the cursor). Records of every other session stay as they are. `write` is true when a record went.
 * cicd-RV15 (TOKEN-17 review): a record no session id is bound to (the session part "-", no cursor, or "<pulse name>|-",
 * a cursor not bound yet) goes too, as the old whole-file delete did: no other session can own it, and forgetting it
 * costs at most one more reminder line.
 * @returns {{ write: boolean, state: { lines: object } }}
 */
function quietForget(state, sid) {
  const raw = state && typeof state === 'object' ? state.lines : null;
  const lines = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const mine = (key) => {
    const s = String(key).slice(String(key).indexOf(' ') + 1);
    return s === sid || s.endsWith(`|${sid}`) || s === '-' || s.endsWith('|-');
  };
  const kept = Object.fromEntries(Object.entries(lines).filter(([key]) => !mine(key)));
  return { write: Object.keys(kept).length !== Object.keys(lines).length, state: { lines: kept } };
}

/**
 * Forgets printed sets after a compaction, so the next pulse, receive or hook turn prints the line again. With
 * `session` (TOKEN-17, the compacted session's id) only that session's records go, so another session that shares the
 * data folder keeps its own; without it (the old call) the whole file goes. Never throws.
 */
function forgetQuiet(folder, { file = null, session = null } = {}) {
  try {
    const f = file ?? quietFile(folder);
    if (!f) return false;
    if (!session) {
      fs.rmSync(f, { force: true });
      return true;
    }
    let state;
    try {
      state = JSON.parse(fs.readFileSync(f, 'utf8'));
    } catch {
      return true; // missing or broken: nothing is remembered, so every line prints anyway
    }
    const r = quietForget(state, String(session));
    if (r.write) writeJsonFile(f, r.state);
    return true;
  } catch {
    return false;
  }
}

// ---- The decide-list reminder (REMIND-HOOK, REMIND-LIB) -----------------------------------------------------------
// Why: hook-context.mjs (every main-session turn) and hook-after-compact.mjs (after a compaction) both give the owner
// reminder "N waiting on you: <ids>" with one recommendation per named id (decideText). It lived as two copies (one
// inlined in the after-compact hook), so the two lines could drift; now both hooks call decideLine and inTrackSession here.
// The list is the one `ravenseat decide` shows (cli/decide.mjs currentInbox: queueBoard.board's inbox on the queue with
// done focus stages taken out, sorted by lib/queueDecisions.js, most impact first), without the git and transcript
// inputs (branch state, silent or spinning tracks, a red base): those cost a git call per turn, and decide shows them.
// Friction: a few lines only while something waits; it stops nothing. Tested in lib/__tests__/ownerWait.test.ts (the
// line) and lib/__tests__/contextGuard.test.ts (through hook-context.mjs).
const DECIDE_MAX_IDS = 5;
const DECIDE_MAX_RECOMMENDATION = 60;
const DECIDE_MIN_RECOMMENDATION = 20;
/** The whole reminder; contextGuard.js AFTER_COMPACT_CAPS.decide leaves a longer one out (a test keeps them equal). */
const DECIDE_MAX_CHARS = 400;

// AUD-B5-3 (audit Bolk 5, 9a/9c): building the board costs about 75 cold modules (178-249 ms) on every owner message,
// mostly to find that the waiting set did not change. With `quiet` and a `stamp` (queue.json mtimeMs and size), the
// remembered set and line are kept under "decide-cache <session>" in the same quiet state file, keyed on the stamp, the
// reminder and a 10-minute time bucket (the focus evaluation and the board read `now`). An unchanged key gives the
// remembered line through the same quiet rule, without queueLogic, queueBoard or the queue itself (`queue` may be a
// function that loads it). forgetQuiet drops the record with the session's others, so a compaction rebuilds it.
const DECIDE_BUCKET_MS = 10 * 60_000;

/** The decide cache's key: the queue file stamp, the reminder and the time bucket; null without a usable stamp. */
function decideCacheKey(stamp, reminder, now) {
  const m = Number(stamp?.mtimeMs);
  const s = Number(stamp?.size);
  if (!Number.isFinite(m) || !Number.isFinite(s)) return null;
  return `${m}:${s}|${reminder}|${Math.floor(now / DECIDE_BUCKET_MS)}`;
}

/** The decide cache's file and record name for `quiet`, or null when there is no quiet file. Never throws. */
function decideCacheSlot(quiet) {
  try {
    const file = quiet.file ?? quietFile(quiet.folder);
    if (!file) return null;
    const session = quiet.session ?? cursorSession(quiet.folder ?? path.dirname(file));
    return { file, name: `decide-cache ${session}` };
  } catch {
    return null;
  }
}

/** The remembered { set, line } for `key` in the slot, or null (missing, broken or another key). */
function readDecideCache(slot, key) {
  try {
    const rec = JSON.parse(fs.readFileSync(slot.file, 'utf8'))?.lines?.[slot.name];
    if (rec?.key !== key || !Array.isArray(rec.set)) return null;
    return { set: rec.set.map(String), line: typeof rec.line === 'string' ? rec.line : null };
  } catch {
    return null;
  }
}

/** Remembers { set, line } under `key` in the slot; the other records stay. A failed write only means a rebuild next time. */
function writeDecideCache(slot, key, set, line, now) {
  let state = null;
  try {
    state = JSON.parse(fs.readFileSync(slot.file, 'utf8'));
  } catch {
    state = null; // missing or broken: start a new state
  }
  const raw = state && typeof state === 'object' ? state.lines : null;
  const lines = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : {};
  lines[slot.name] = { key, set, line, at: new Date(now).toISOString() };
  const keep = Object.entries(lines)
    .sort((a, b) => String(b[1]?.at ?? '').localeCompare(String(a[1]?.at ?? '')))
    .slice(0, QUIET_KEEP);
  writeJsonFile(slot.file, { lines: Object.fromEntries(keep) });
}

/**
 * The decide-list reminder line, or null when nothing waits, with `reminder` (ownerQuestions.reminder) off, without a
 * queue, or on any error (advice only, the hooks fail open). Lazy requires: wait.mjs and the board never need them.
 * `queue` is the queue or a function that loads it (called only when the board is built); `stamp` ({ mtimeMs, size }
 * of queue.json) turns on the decide cache when `quiet` is set (AUD-B5-3, above).
 */
function decideLine(queue, { reminder = 'ladder', now = Date.now(), quiet = null, stamp = null } = {}) {
  try {
    if (reminder === 'off' || !queue) return null;
    // U3 (audit 12.12 section 4.1): with `quiet` (OQ-QUIET, kind "decide") the line comes only when the set of waiting
    // ids changed since it was last given in this session, again after compaction (forgetQuiet) and every turn with
    // reminder "full". The empty set is recorded too, so the same ids waiting again give the line again.
    const quietOk = (ids) => !quiet || reminder === 'full' || quietSays(ids, { kind: 'decide', ...quiet });
    const key = quiet && !quiet.force ? decideCacheKey(stamp, reminder, now) : null;
    const slot = key ? decideCacheSlot(quiet) : null;
    const hit = slot ? readDecideCache(slot, key) : null;
    if (hit) return quietOk(hit.set) && hit.line ? hit.line : null;
    if (typeof queue === 'function') queue = queue();
    if (!queue) return null;
    const built = decideBuild(queue, now);
    if (slot) writeDecideCache(slot, key, built.set, built.line, now);
    if (!quietOk(built.set) || !built.line) return null;
    return built.line;
  } catch {
    return null; // error-ignored: a reminder only, the hooks fail open
  }
}

/**
 * May the reminder offer "as recommended" for this card? Only when cli/decide.mjs bulkPlan takes it (the same rules: a
 * recommended option that is Seen, or whose command is an owner answer with no text to fill in, and no line queued in away
 * mode), and nothing it does is left unsaid here: a file grant or a one-way door, also when only a reviewer calls it one
 * (queueDecisions.js dangerView), is shown by `ravenseat decide` only.
 */
function bulkOk(x, items, queue) {
  const DEC = require('./queueDecisions.js');
  const id = String(x.id);
  if (DEC.bulkCard(items, x.id).card !== x) return false; // two cards on one id: only one of them would be answered
  if (/^ask-\d+$/.test(id) || (x.options ?? []).some((o) => String(o.label ?? '').trim().startsWith('Run it'))) return false;
  const oneWay = x.danger?.oneWay || (x.danger?.disagree ?? []).some((d) => /\bdoor one-way\b/.test(d));
  if (oneWay || (x.verb === 'decide' && require('./questionActions.js').grantInfoLine(queue.question?.[id]))) return false;
  const o = (x.options ?? []).find((op) => op.recommended);
  if (!o) return false;
  if (o.action?.type === 'keep') return require('./decideSeen.js').seenable(x);
  return !(o.needsText && !o.optionalText) && Boolean(DEC.cliArgs(o.action)?.includes('owner'));
}

/**
 * Builds the decide list: the set the quiet rule remembers (the ids and their recommendations) and the reminder, null
 * when nothing waits. Throws on a broken queue (decideLine fails open).
 */
function decideBuild(queue, now) {
  let shown = queue;
  try {
    const fe = require('./queueLogic.js').focusWithoutDone(queue, now);
    if (fe.focus) shown = { ...queue, focus: fe.focus };
  } catch {
    // the focus evaluation failed: the queue as it is (as decide does)
  }
  // HOOK-PERF-INBOX-1: only the inbox, not every card of the board (equal to board(shown, { now }).inbox).
  const inbox = require('./queueBoard.js').inboxOnly(shown, { now });
  const items = require('./queueDecisions.js').decisions(inbox);
  const rows = items.map((x) => {
    const id = String(x.id);
    const rec = oneLine(x.recommendation ?? x.options?.find((o) => o.recommended)?.label);
    return {
      id,
      rec: cut(rec, DECIDE_MAX_RECOMMENDATION),
      whole: rec.length <= DECIDE_MAX_RECOMMENDATION,
      bulk: bulkOk(x, items, queue),
    };
  });
  // TOKEN-17: the recommendations are part of the remembered set, so a changed recommendation gives the reminder again
  // even when the ids are the same.
  const set = [...rows.map((r) => r.id), ...rows.filter((r) => r.rec).map((r) => `rec:${r.id}:${r.rec}`)];
  return { set, line: rows.length ? decideText(rows) : null };
}

/**
 * The reminder (SLOT-COUNT-1): "N waiting on you: <ids>, answer by id", then `  - <id>: Recommend: <X>` per named id, or
 * `no recommendation`. No numbers: `ravenseat decide` also reads silent tracks, aging and Seen marks (decideBuild does
 * not), so a position here can be another item there. "as recommended" is offered only when it covers just what is
 * shown: every waiting item named, each recommendation whole, and each one that answer can apply (bulkOk).
 * At most DECIDE_MAX_CHARS: long recommendations are cut to share the room, and when each would get less than
 * DECIDE_MIN_RECOMMENDATION fewer ids are named (the rest is "+k more"), never an id without its item.
 * @param {{ id: string, rec: string, whole: boolean, bulk: boolean }[]} rows
 */
function decideText(rows) {
  const build = (n, width) => {
    const named = rows.slice(0, n);
    const more = rows.length > n ? ` +${rows.length - n} more` : '';
    const bulk = !more && rows.every((r) => r.rec && r.whole && r.rec.length <= width && r.bulk);
    const how = bulk ? ', I recommend "as recommended", or answer by id' : ', answer by id';
    const items = named.map((r) => `  - ${r.id}: ${r.rec ? `Recommend: ${cut(r.rec, width)}` : 'no recommendation'}`);
    return [`${rows.length} waiting on you: ${named.map((r) => r.id).join(', ')}${more}${how}`, ...items].join('\n');
  };
  for (let n = Math.min(rows.length, DECIDE_MAX_IDS); n > 0; n--)
    for (let width = DECIDE_MAX_RECOMMENDATION; width >= DECIDE_MIN_RECOMMENDATION; width--) {
      const text = build(n, width);
      if (text.length <= DECIDE_MAX_CHARS) return text;
    }
  return `${rows.length} waiting on you: see ravenseat decide`; // not even one id fits (a very long one)
}

/**
 * HOST-REV-1: set to 1 by lib/reviewerStart.js on the client it starts as a reviewer or triage helper, and so on its hooks.
 * Such a run is a main session in the main checkout, and its prompt is Ravenseat's, not the owner's. The payload cannot say
 * so: it has an agent type and no agent id, as when the owner starts the orchestrator with --agent. That helper has no shell,
 * so it cannot start anything that inherits the mark.
 * CDX-HOST-1: cli/advReview.mjs sets it too, on the outside agent it starts as a reviewer (codex or another program). That one
 * has a shell, so what it starts inherits the mark; clients/codex/policyCodex.js (isMarked) reads it there.
 */
const HELPER_RUN_ENV = 'RAVENSEAT_HELPER_RUN';
const isHelperRun = (env = process.env) => env[HELPER_RUN_ENV] === '1';

/**
 * True when the hook runs in a track, where the reminder never shows: a subagent (agent.id in the hook input as
 * the client's hooks.read gives it, from agent_id), a helper Ravenseat started itself (isHelperRun) or a session whose cwd
 * is a linked git worktree. False on any error (the main session is the safe default for advice).
 */
function inTrackSession(input, env = process.env) {
  if (input?.agent?.id || isHelperRun(env)) return true;
  try {
    const PR = require('./projectRoot.js');
    const t = PR.gitTree(input?.cwd ?? process.cwd());
    return !!t && !PR.samePath(t.top, t.main);
  } catch {
    return false;
  }
}

// ---- The away loop (FL-5) ------------------------------------------------------------------------------------------
// Why: when the owner leaves, an orchestrator may set up its own recurring check (CronCreate or /loop) so the queue
// keeps moving. Such a loop had a 7-day limit and nothing stopped it when the owner came back, so it kept firing (and
// costing tokens) next to the owner's own conversation. `ravenseat pulse-check --until <HH:MM|ISO> [--max-ticks <n>]`
// gives the loop an end, and hook-context.mjs ends it on the owner's next message.
// The state (<dataFolder>/away-loop.json, family away-loop): { started, until, max_ticks, ticks, last_tick,
// ended?: { at, why } }. Friction: none by itself; --until is opt-in per loop, a tick costs one small file write, and an
// ended loop only prints its one LOOP END line.

/** The away loop's state file in the data folder (lib/store/families.js). */
const AWAY_LOOP_FILE = require('./store/families.js').family('away-loop').file;

/**
 * The end time of `--until`: HH:MM is the next such local time (today, or tomorrow when it has passed), otherwise an
 * ISO time (it must name a date). Null for anything else. A loop's end is resolved once: awayLoopTick keeps the recorded
 * end when a passed HH:MM comes back rolled to tomorrow (UNTIL-1).
 */
function parseUntil(text, now = Date.now()) {
  const s = String(text ?? '').trim();
  const hm = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (hm) {
    const h = Number(hm[1]);
    const m = Number(hm[2]);
    if (h > 23 || m > 59) return null;
    const d = new Date(now);
    d.setHours(h, m, 0, 0);
    if (d.getTime() <= now) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  if (!/^\d{4}-\d{2}-\d{2}/.test(s)) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}

/** HH:MM in local time. */
function clockText(ms) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/**
 * One tick of the away loop. The same --until and --max-ticks continue the recorded loop; anything else starts a new
 * one at tick 1. The end: the time has passed, or this tick is past max ticks (so --max-ticks 3 runs three real
 * pulses and the fourth tick ends it), or the loop was already ended (the owner came back). `end` is the reason or null.
 * @param {object|null} state  @param {{ until: number, maxTicks?: number|null, now?: number }} o
 * @returns {{ state: object, end: string|null }}
 */
function awayLoopTick(state, { until, maxTicks = null, now = Date.now() }) {
  // UNTIL-1: pulse-check parses --until on every tick, and parseUntil rolls an HH:MM that has passed to tomorrow. A
  // recorded loop with the same clock time whose end has passed, and the given end its next day, is the same loop:
  // its recorded (first-tick) end counts, so the loop ends by time instead of starting over every tick.
  // AUD-B3-4 (B8): an ENDED loop whose last sign of life is hours back is last night's; the same --until HH:MM tonight
  // is a new loop (rolled to its next occurrence), not that loop's end, which used to stop night 2 on its first tick.
  if (
    state &&
    typeof state === 'object' &&
    (state.max_ticks ?? null) === maxTicks &&
    rolledEnd(Date.parse(state.until), until, now) &&
    !newNight(state, now)
  )
    until = Date.parse(state.until);
  const untilIso = new Date(until).toISOString();
  const nowIso = new Date(now).toISOString();
  const same = state && typeof state === 'object' && state.until === untilIso && (state.max_ticks ?? null) === maxTicks;
  const base = same ? state : { started: nowIso, until: untilIso, max_ticks: maxTicks, ticks: 0 };
  // A tick of an ended loop (its cron not stopped yet) is recorded as seen, so it stays ended (newNight).
  if (base.ended) return { state: same ? { ...base, last_tick: nowIso } : base, end: String(base.ended.why ?? 'the loop has ended') };
  const next = { ...base, ticks: (Number(base.ticks) || 0) + 1, last_tick: nowIso };
  let why = null;
  if (now >= until) why = `the time ${clockText(until)} has passed`;
  else if (maxTicks != null && next.ticks > maxTicks) why = `${maxTicks} ticks reached`;
  if (why) next.ended = { at: nowIso, why };
  return { state: next, end: why };
}

/**
 * Is `next` the HH:MM `prev` rolled to its next day by parseUntil? `prev` has passed, `next` is still ahead, both show
 * the same local clock time, and they are a day apart (23 to 25 h, for a daylight saving change in between).
 */
function rolledEnd(prev, next, now) {
  if (!Number.isFinite(prev) || !Number.isFinite(next) || prev > now || next <= now) return false;
  const gap = next - prev;
  return gap >= 23 * 3600_000 && gap <= 25 * 3600_000 && clockText(prev) === clockText(next);
}

/** AUD-B3-4 (B8): how long an ended loop can be silent before a tick with its rolled end is a new night's loop. */
const NEW_NIGHT_GAP_MS = 6 * 3600_000;

/**
 * Is this tick a new loop rather than a late tick of the recorded one? Only for an ended loop: its last tick (or its
 * end) is more than NEW_NIGHT_GAP_MS back. A cron that keeps ticking after LOOP END updates last_tick, so it stays
 * ended; night 2 starts hours after night 1 ended. A state with no readable time is never a new night (as before).
 */
function newNight(state, now) {
  if (!state?.ended) return false;
  const seen = [Date.parse(state.last_tick), Date.parse(state.ended?.at)].filter(Number.isFinite);
  return seen.length > 0 && now - Math.max(...seen) > NEW_NIGHT_GAP_MS;
}

/** The one line pulse-check prints when the loop has ended. */
const loopEndLine = (why) => `LOOP END: ${why}. Stop the recurring check.`;

/** Is an away loop recorded as running (started and not ended)? */
const awayLoopRunning = (state) => !!(state && typeof state === 'object' && state.until && !state.ended);

/**
 * Is this message the loop's own scheduled prompt? The prompt must run `pulse-check --until`, so it names both. The
 * owner's own words do not. Friction: a loop whose prompt does not name the command is read as the owner, which only
 * ends the loop early (no tokens lost).
 */
const isLoopPrompt = (prompt) => /pulse-check\b[^\n]*--until\b/.test(String(prompt ?? ''));

/** The line hook-context.mjs adds when the owner is back while an away loop runs. */
const OWNER_BACK_LINE = 'The owner is back: stop the away loop now (CronDelete / end the /loop), then answer them.';

/**
 * Is this message the owner coming back while an away loop runs (FL-5 item 2)? Only in the orchestrator session, only
 * with a running loop, and never for the loop's own prompt or a system message (`isSystem`: contextGuard.isSystemMessage).
 * Advice only: the hook adds OWNER_BACK_LINE and records the loop as ended, never a block.
 */
function ownerBack({ state, prompt, orchestrator, isSystem = false }) {
  if (!orchestrator || isSystem || !awayLoopRunning(state)) return false;
  return !isLoopPrompt(prompt);
}

/** How long an offered away loop runs (one night); fixed since SETTINGS-CUT-B1R (awayLoop.maxHours is retired). */
const AWAY_LOOP_HOURS = 10;

/**
 * The away loop offer (FL-5 item 3, setting awayLoop.offer, off by default): when the owner's message is a leaving
 * phrase (`isPause`: contextGuard.isPauseMessage) in the orchestrator session and no loop runs, one line telling the
 * model to ask ONE question: a recurring check with `pulse-check --until <now + 10 h>`. Null otherwise.
 * Friction: one line and one question; a yes costs a turn per tick until the loop ends itself.
 * @param {{ cfg: object, orchestrator: boolean, isPause: boolean, state: object|null, now?: number, cli?: string }} o
 */
function awayOfferLine({ cfg, orchestrator, isPause, state, now = Date.now(), cli = 'ravenseat' }) {
  const a = cfg?.awayLoop ?? {};
  if (a.offer !== true || !orchestrator || !isPause || awayLoopRunning(state)) return null;
  const hours = AWAY_LOOP_HOURS;
  const end = now + hours * 3600_000;
  const until = hours < 24 ? clockText(end) : new Date(end).toISOString();
  return (
    `Away loop offer (awayLoop.offer): ask the owner ONE question: keep the queue moving while they are away with a ` +
    `recurring check (CronCreate or /loop) whose prompt runs \`${cli} pulse-check --agent --until ${until}\` (${hours} h, it ` +
    `ends itself then or when they write again)? Set it up only on a yes.`
  );
}

/** The away loop's state, or null (missing or broken: no loop). */
function readAwayLoop(folder) {
  try {
    return JSON.parse(fs.readFileSync(path.join(folder, AWAY_LOOP_FILE), 'utf8'));
  } catch {
    return null;
  }
}

/** Writes the state atomically (tmp + renameWithRetry). False when it could not be written. */
function writeAwayLoop(folder, state) {
  return writeJsonFile(path.join(folder, AWAY_LOOP_FILE), state);
}

/** Writes JSON atomically (tmp + renameWithRetry). False when it could not be written; the tmp file is then removed. */
function writeJsonFile(file, state) {
  try {
    // lib/store/fileBackend.js writeText: a unique tmp name, removed on a failure (GL-3).
    require('./store/fileBackend.js').writeText(file, JSON.stringify(state, null, 2) + '\n', { mkdir: false });
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  AWAY_LOOP_FILE,
  parseUntil,
  awayLoopTick,
  loopEndLine,
  awayLoopRunning,
  isLoopPrompt,
  OWNER_BACK_LINE,
  ownerBack,
  awayOfferLine,
  readAwayLoop,
  writeAwayLoop,
  waitingOnYouLine,
  QUIET_KEEP,
  quietFile,
  quietStep,
  quietSays,
  quietForget,
  forgetQuiet,
  hookQuietSession,
  decideLine,
  bulkOk,
  HELPER_RUN_ENV,
  isHelperRun,
  inTrackSession,
  REMINDERS,
  OWNER_BY,
  HEARTBEAT_FILE,
  LISTENING_MAX_AGE_MS,
  lastLogNr,
  snapshot,
  startBase,
  ownerActions,
  trackKeys,
  tracksLine,
  actedLine,
  pidAlive,
  heartbeatState,
};
