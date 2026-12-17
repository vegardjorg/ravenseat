// =============================================================
// awayStops.js: away mode (JAM-7, FR-35). A merge stop that only the owner can pass becomes ONE morning decide item, so
// the loop files it and moves on to work that needs no owner, instead of idling or retrying the same stop all night.
//
// Why: the night of 06.12-07.12 every merge needed --force-red-base or --force-red-gate (an override flag asks the
// owner), the orchestrator was told not to ask, and nothing moved for about 8 hours; the morning began with no list of
// what waited (plans/queue-jam-rootcause-2026-12-07.md).
//
// THE STOP (parseStop): the text `ravenseat merge` printed (and its exit code). A stop the owner can pass names its
// override flag (`On the owner's word only: ravenseat merge <id> --force-red-base`); exit 9 is the red base
// (lib/baseHealth.js EXIT_RED_BASE). No STOP line and no exit 9 is no stop: after JAM-1 a gate run cut off only by the time
// budget is not a stop (merge runs the gates once itself), so it gives no item.
//
// THE ITEM (stopItem): one plain owner question per task and stop kind, id `stop-<task>-<kind>`, with the facts, the
// override command and "Recommend: X, because Y". It goes in with `ravenseat question --file <json>` (questionFile), so
// `ravenseat since`, `decide` and the board show it like any owner question. The same stop again gives the same id, and
// an id already registered (open or answered) is not filed again (dedupe; the answer is the owner's word for it).
// JAM-7B: `ravenseat merge` files it itself while away (fileStop; cli/baseHealth.mjs fileAwayStop) and prints FILED <id>.
//
// Pure: no file, git or process. Tested in tests/orchestrator/lib/__tests__/awayStops.test.ts.
// =============================================================
'use strict';

/** The exit code of a merge stopped on a red base (lib/baseHealth.js EXIT_RED_BASE). */
const EXIT_RED_BASE = 9;
/** Question ids follow lib/logic/questions.js QUESTION_ID_PATTERN (at most 40 characters). */
const ID_MAX = 40;
/** The id prefix of an away stop item (stopsFirst puts these first in the morning list). */
const PREFIX = 'stop-';

/**
 * The owner-only stops, by override flag: a short title, the recommended choice and its reason, and what the other
 * choice (the override) means. Each recommendation keeps the gate; the override is the owner's word only.
 */
const KINDS = Object.freeze({
  'red-base': {
    flag: '--force-red-base',
    title: 'the base branch is red',
    recommend: 'Fix the base first, then merge',
    because: 'a merge on a red base hides which change broke it, and the fix task merges past the stop by itself',
  },
  'gate-red': {
    flag: '--force-red-gate',
    title: 'the quick gates were red on the track',
    recommend: 'Fix round on the track (resume --reason fix)',
    because: 'the gates were red on this commit, so the code would land red on the base branch',
  },
  partial: {
    flag: '--allow-partial',
    title: 'the last delivery was PARTIAL',
    // FIXUSER-6: the resume needs no owner dialog; --allow-partial is an override flag and asks the owner (approvalAsk).
    recommend: 'Resume the track to DONE, then receive',
    because: 'a partial delivery is unfinished and no gates ran on it; the resume needs no dialog, the override asks the owner',
  },
  secret: {
    flag: '--allow-secret',
    title: 'receive found a possible secret',
    recommend: 'Check the hit before any merge',
    because: 'a real key merged into git must be changed; only a false alarm may pass',
  },
  focus: {
    flag: '--allow-focus',
    title: 'the branch adds test focus markers',
    recommend: 'Fix round that removes the markers',
    because: 'a focus marker makes the runner skip the other tests',
  },
  catalog: {
    flag: '--allow-catalog',
    title: 'a stop rule from the checks catalog hit',
    recommend: 'Fix round on the catalog finding',
    because: 'the catalog rule stops this class of bug before it lands',
  },
  guard: {
    flag: '--allow-guard',
    title: 'the merge guard stopped the branch',
    recommend: 'Hold; grant the files or wire them',
    because: 'the branch changes files it does not own (another task, a hotspot or a protected path)',
  },
});
const BY_FLAG = new Map(Object.entries(KINDS).map(([kind, k]) => [k.flag, kind]));

const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const cut = (s, n) => (s.length <= n ? s : `${s.slice(0, n - 3).trimEnd()}...`);

/** The question id of a stop: `stop-<task>-<kind>`, only id-safe characters, at most 40. */
function stopId(task, kind) {
  const safeTask = String(task ?? '').replace(/[^A-Za-z0-9._-]/g, '-') || 'task';
  const tail = `-${kind}`;
  return `${PREFIX}${safeTask}`.slice(0, ID_MAX - tail.length) + tail;
}

/**
 * The owner-only stop in a merge's output, or null when there is none.
 * @param {{ text?: string, exitCode?: number|null, task?: string|null }} o  text = what merge printed; task = the id
 *   merged (used when the text does not name it)
 * @returns {{ task: string, kind: string, override: string, stopLine: string, tip: string|null, exitCode: number|null }|null}
 */
function parseStop({ text = '', exitCode = null, task = null } = {}) {
  const all = String(text ?? '');
  const stopAt = all.search(/STOP:/);
  const redBaseExit = exitCode === EXIT_RED_BASE;
  // No STOP line: not a stop (a time-out only run says "merge runs them once now", JAM-1), unless exit 9 says red base.
  if (stopAt < 0 && !redBaseExit) return null;
  const body = stopAt < 0 ? all : all.slice(stopAt);
  // The override command: the flag named after "owner's word only" first, otherwise any known flag on a merge command.
  let kind = null;
  let cli = null;
  let id = task ? String(task) : null;
  const flagRe = /(\S+)\s+merge\s+(\S+)\s+(--[a-z-]+)/g;
  const found = [];
  for (const m of body.matchAll(flagRe)) if (BY_FLAG.has(m[3])) found.push({ at: m.index, cli: m[1].replace(/^`/, ''), id: m[2], flag: m[3] });
  const word = body.search(/owner's word only/i);
  const pick = (word >= 0 && found.find((f) => f.at > word)) || found[0] || null;
  if (pick) {
    kind = BY_FLAG.get(pick.flag);
    cli = pick.cli;
    id = pick.id.replace(/`$/, '');
  } else if (redBaseExit || /not merged on a red base/.test(body)) kind = 'red-base';
  else if (/the merge guard stopped/.test(body)) kind = 'guard';
  if (!kind) return null;
  if (!id) {
    const named = /STOP:\s+(\S+) is not merged/.exec(body) ?? /;\s+(\S+) is not merged on a red base/.exec(body);
    id = named ? named[1] : null;
  }
  if (!id) return null;
  const stopLine = cut(oneLine((body.split('\n')[0] ?? '').replace(/^STOP:\s*/, '')), 300);
  const tipM = /(?:red at|commit \(|merged tree)\s*([0-9a-f]{7,40})/.exec(body);
  return {
    task: id,
    kind,
    override: `${cli ?? 'ravenseat'} merge ${id} ${KINDS[kind].flag}`,
    stopLine,
    tip: tipM ? tipM[1] : null,
    exitCode: typeof exitCode === 'number' ? exitCode : null,
  };
}

/**
 * The decide item for one stop: an owner question card (type question, category technical) with two choices, the
 * recommended one first. `recommendation` is the exact text of that choice (lib/logic/questions.js requires it).
 */
function stopItem(stop) {
  const k = KINDS[stop.kind];
  const override = cut(`Override once: ${k.flag}`, 60);
  const recommend = cut(k.recommend, 60);
  const facts = [
    `${stop.task} stopped at merge: ${k.title}`,
    stop.tip ? `at ${stop.tip.slice(0, 12)}` : null,
    stop.exitCode != null ? `exit ${stop.exitCode}` : null,
  ].filter(Boolean).join(', ');
  const context = cut(
    `${facts}. Merge said: ${stop.stopLine} Recommend: ${recommend}, because ${k.because}. ` +
      `Filed in away mode; the loop went on with work that needs no owner. Override: ${stop.override}`,
    600,
  );
  return {
    id: stopId(stop.task, stop.kind),
    task: stop.task,
    kind: stop.kind,
    override: stop.override,
    question: {
      type: 'question',
      text: `${stop.task} is not merged: ${k.title}. Hold for the fix, or override once?`,
      category: 'technical',
      context,
      recommendation: recommend,
      choices: [recommend, override],
      if_yes: cut(`${stop.task} waits for the fix (${k.because}); the loop keeps going with other work.`, 300),
      if_no: cut(`The orchestrator runs ${stop.override} once on your word (logged as an override).`, 300),
      source: 'away-stops',
    },
  };
}

/**
 * Many stops (the same one may come back each round) into one item per task and stop kind, first seen first.
 * @param {Array<object|null>} stops  parseStop results (null skipped)
 */
function dedupeStops(stops) {
  const by = new Map();
  for (const s of stops ?? []) {
    if (!s) continue;
    const id = stopId(s.task, s.kind);
    if (!by.has(id)) by.set(id, stopItem(s));
  }
  return [...by.values()];
}

/**
 * The `ravenseat question --file` content for the stops not registered yet: { "<id>": { type, text, ... } }.
 * @param {Array<object|null>} stops  parseStop results
 * @param {Record<string, object>} [existing]  queue.question (an id there, open or answered, is not filed again)
 */
function questionFile(stops, existing = {}) {
  const out = {};
  for (const item of dedupeStops(stops)) if (!Object.hasOwn(existing ?? {}, item.id)) out[item.id] = item.question;
  return out;
}

/**
 * JAM-7B: the owner-only stop of one merge, filed on the queue in memory as its decide item while the owner is away
 * (cli/baseHealth.mjs fileAwayStop calls it under the queue lock, then writes the queue). Not away, no owner-only stop,
 * or its id already registered (open or answered): nothing changes. The card goes in strict, as `ravenseat question`.
 * @param {object} queue queue.json (queue.question gets the item)
 * @param {{ away: boolean, text?: string, exitCode?: number|null, task?: string|null,
 *   setQuestion: (queue: object, input: object, now?: string, o?: object) => { set: string[], error: string[] }, now?: string }} o
 * @returns {{ filed: string[], error: string[] }}
 */
function fileStop(queue, { away, text = '', exitCode = null, task = null, setQuestion, now } = {}) {
  if (!away || !queue || typeof setQuestion !== 'function') return { filed: [], error: [] };
  const input = questionFile([parseStop({ text, exitCode, task })], queue.question ?? {});
  if (!Object.keys(input).length) return { filed: [], error: [] };
  const r = setQuestion(queue, input, now ?? new Date().toISOString(), { strict: true });
  return r.error.length ? { filed: [], error: r.error } : { filed: r.set, error: [] };
}

/** The morning list with the away stop items first (stable; the rest keep their order). */
function stopsFirst(items) {
  const list = Array.isArray(items) ? items : [];
  const isStop = (x) => {
    const id = String(x?.id ?? '');
    return id.startsWith(PREFIX) && Object.keys(KINDS).some((k) => id.endsWith(`-${k}`));
  };
  return [...list.filter(isStop), ...list.filter((x) => !isStop(x))];
}

/**
 * AUTO-UNBLOCK-1: the away stops still open on a task: [{ id, kind }] for each `stop-<task>-<kind>` registered in
 * queue.question and not in queue.resolved. The task waits on the owner while one is open (lib/autoUnblock.js parks it
 * when its claim blocks others); once each is answered it is continued.
 * @param {string} task the task id
 * @param {Record<string, object>|null|undefined} questions queue.question
 * @param {Iterable<string>} [resolved] queue.resolved
 */
function openStops(task, questions, resolved = []) {
  const done = resolved instanceof Set ? resolved : new Set(resolved ?? []);
  const q = questions && typeof questions === 'object' ? questions : {};
  const out = [];
  for (const kind of Object.keys(KINDS)) {
    const id = stopId(task, kind);
    if (Object.hasOwn(q, id) && !done.has(id)) out.push({ id, kind });
  }
  return out;
}

module.exports = { EXIT_RED_BASE, KINDS, PREFIX, stopId, parseStop, stopItem, dedupeStops, questionFile, fileStop, stopsFirst, openStops };
