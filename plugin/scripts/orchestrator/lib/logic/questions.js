// =============================================================
// logic/questions.js: proposed tasks, owner questions and resolutions, and owner answers that cannot be lost.
//
// approve and statusAtAdd (proposed), setQuestion, resolve, questionOverview and the logged marks, waitingOnError,
// resolveWaits and ownerAnswerBonus (an answer always reaches the task), answerBlock, and migrBlockText (the migration
// block as text, common for start and pick).
//
// Part of the queueLogic.js split: lib/queueLogic.js re-exports every name, so callers keep requiring queueLogic.js.
// Used by queueLogic.js (the facade) and by logic/select.js, pick.js, external.js.
// Tested in lib/__tests__/queueQuestion.test.ts, queueAnswer.test.ts and queueSaverMode.test.ts (through
// queueLogic.js).
// =============================================================

const { utcText, cutText, addToBonus } = require('./base.js');

// ---- Proposed ----------------------------------------------------------------------------------------------

/**
 * Is `added_by` an agent? The protocol says that agents set their own id: a track (a task id in the queue, also a
 * fix round like "A-4-r2"), a reviewer ("rev-…", "review …") or a fold/investigation agent ("… agent …"). The owner
 * (add-to-queue) and the orchestrator use other labels, and their tasks go straight to waiting.
 */
function isAgentSource(addedBy, tasks = []) {
  const s = String(addedBy ?? '').trim();
  if (!s) return false;
  const ids = new Set(tasks.map((o) => o.id));
  if (ids.has(s)) return true;
  const withoutRound = s.replace(/-(?:r|round)\d+$/i, '');
  if (withoutRound !== s && ids.has(withoutRound)) return true;
  if (/^hook:/.test(s)) return false; // a plugin (lib/pluginActions.js), also one with "agent" in its name
  return /^(?:rev|review|fold)\b/i.test(s) || /\bagent\b/i.test(s);
}

/**
 * The status a new task gets in `queue.mjs add`: proposed when an agent added it, otherwise waiting. `approved` (the flag
 * --approved, only for the orchestrator or the owner) gives waiting regardless, for example for a HIGH finding from review.
 */
function statusAtAdd(fresh, tasks = [], { approved = false } = {}) {
  if (approved) return 'waiting';
  return isAgentSource(fresh?.added_by, tasks) ? 'proposed' : 'waiting';
}

/** How many proposals one track may have waiting for the owner. An agent should not be able to bury the owner in work. */
const MAX_OPEN_PER_TRACK = 3;

/**
 * Makes a task from a track's `ravenseat add` a proposal from that track: the branch says who, and the file cannot approve
 * itself. So that a track only has to say what the work is, domain, project and feature follow the track when they are not
 * given, and the class is K. What the task gives itself wins.
 */
function asTrackProposal(task, track, tasks = []) {
  if (!task || typeof task !== 'object' || Array.isArray(task)) return;
  for (const k of ['approved', 'approved_by', 'auto_accepted']) delete task[k];
  task.added_by = track;
  const from = tasks.find((o) => o.id === track);
  for (const k of ['domain', 'project', 'feature']) if (task[k] == null && from?.[k] != null) task[k] = from[k];
  if (task.class == null) task.class = 'K';
}

/** The refusal when a track would pass MAX_OPEN_PER_TRACK open proposals, or null. */
function trackLimitError(track, tasks = [], adding = 0) {
  const open = tasks.filter((o) => o.added_by === track && o.status === 'proposed').length;
  if (open + adding <= MAX_OPEN_PER_TRACK) return null;
  return `${track} has ${open} open proposal(s), and a track may have ${MAX_OPEN_PER_TRACK}. Put the rest in your report.`;
}

/**
 * Approves proposed tasks: proposed → waiting. Changes tasks in `queue` (the caller writes the file under lock).
 * @returns {{ approved: string[], error: string[] }}
 */
function approve(queue, ids, now = new Date().toISOString()) {
  const approved = [];
  const error = [];
  for (const id of ids) {
    const o = (queue.tasks ?? []).find((x) => x.id === id);
    if (!o) error.push(`unknown task ${id}`);
    else if (o.status !== 'proposed') error.push(`${id} is not proposed (status ${o.status})`);
    else {
      o.status = 'waiting';
      o.approved = now;
      approved.push(id);
    }
  }
  return { approved, error };
}

// ---- Owner questions and resolutions -------------------------------------------------------------------
//
// `question`: { "<id>": { type, text, recommendation?, context?, source?, choices?, added_at } } is the text behind the ids in `waiting_on`, so
// the board can show what the owner must answer. `resolutions`: { "<id>": { time, answer, by, logged? } } is the answer with
// a timestamp; the id still sits in `resolved` (that list is what the blockers read). Both fields are optional: an
// old queue.json without them works unchanged. `choices` (optional) is 2-4 short answer options the owner can pick
// with one click on the board or `ravenseat resolve <id> --choice <n|text>`; a question without choices works as before.
// `context` (optional) is the background: why it is asked, kept apart from the question itself so the board can show the
// question first and the background under the recommendation. A question without it works as before.
// `after` (optional, PG-4): the stage tasks a checkpoint question waits for; it stays hidden until they are done
// (questionHidden), so the owner is asked about a result only once the result exists.

/** The types an owner question can have. `condition` is answered with how the condition is fulfilled. */
const QUESTION_TYPES = ['question', 'condition', 'lawyer', 'owner-task'];
const QUESTION_FIELD = new Set([
  'type', 'text', 'recommendation', 'context', 'source', 'choices', 'after', 'added_at', 'category', 'if_yes', 'if_no',
  'no_recommendation_reason', 'why_now',
]);
/**
 * `why_now` (optional, OQ-WHYNOW): one line on why the owner is asked now and not later (what stands still meanwhile).
 * `ravenseat decide` shows it after the recommendation. Never required, so an old post and a question without it work
 * as before; it can be replaced or cleared like `source`.
 */
const WHY_NOW_MAX = 300;
/**
 * `no_recommendation_reason` (audit gap 5): why a question has no recommendation, for a question that has none by design
 * (the plan post-check: only the owner can judge the result). The board, `decide` and the CLI show "No recommendation:
 * <reason>" instead of nothing. A strict new question needs either a recommendation or this reason; with the reason,
 * if_yes and if_no may be left out (there is no recommendation to follow). Friction: an agent must think of a reason
 * instead of leaving the field out; the default keeps the strict check as it was for every question that has a
 * recommendation, so nothing that asks well today is refused. Dropped when a recommendation is set.
 */
const NO_RECOMMENDATION_MAX = 300;
/**
 * The card fields (section 6.1 of plans/autonomi-nivaa-utredning.md): `category` (a key of ask-catalog/categories.json),
 * `context` (what it is about and why it came up now), `if_yes` (what happens when the recommendation is followed) and
 * `if_no` (what happens otherwise). With 3-4 choices if_yes reads "if you follow the recommendation" and if_no "if you
 * choose something else". A NEW plain question from `ravenseat question` or `add` must have them all (strict, owner
 * question 7); the limits below hold for every write.
 */
const CARD_CONTEXT_MAX = 600;
const CARD_IF_MAX = 300;
/**
 * The types that need the full card: a condition, a lawyer's word and an owner task are not choices, so a strict new one
 * needs only `context` (audit gap 6: an owner task never arrives without a why).
 */
const CARD_TYPES = new Set(['question']);
/**
 * The fields an update can replace but never clear (audit gap 7): `null`, "" or blanks on a field that has a text is
 * refused on every write, strict or not, so no path strips the card the owner reads. Friction: a wrong recommendation
 * must be replaced by a better one, not deleted; a field that was never set is not affected.
 */
const CARD_KEEP = ['recommendation', 'context', 'if_yes', 'if_no'];
/** What a strict new question must have filled, in this order (the error names the missing ones). */
const CARD_REQUIRED = ['category', 'context', 'if_yes', 'if_no', 'recommendation'];
/** Same text, ignoring case and whitespace. */
const sameText = (x, y) =>
  String(x ?? '').replace(/\s+/g, ' ').trim().toLowerCase() === String(y ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * The errors for the card fields of one question (setQuestion). `merged` is the question as it will be (input over the
 * earlier post); `strict` asks for the full card (a new plain question from a person or an agent). The message says how to
 * fix it, since the agent that gets it is the one that must.
 */
function cardError(id, s, merged, { strict = false, isNew = false } = {}) {
  const AC = require('../askCatalog.js');
  const f = [];
  if (s.category != null) {
    const e = AC.categoryError(s.category);
    if (e) f.push(e);
  }
  for (const [k, max] of [['if_yes', CARD_IF_MAX], ['if_no', CARD_IF_MAX]]) {
    const v = s[k];
    if (v != null && (typeof v !== 'string' || v.length > max)) f.push(`${k} must be at most ${max} characters of text`);
  }
  const nr = s.no_recommendation_reason;
  if (nr != null && (typeof nr !== 'string' || nr.length > NO_RECOMMENDATION_MAX))
    f.push(`no_recommendation_reason must be at most ${NO_RECOMMENDATION_MAX} characters of text`);
  if (!strict || !isNew) return f;
  if (typeof s.context === 'string' && s.context.length > CARD_CONTEXT_MAX)
    f.push(`context must be at most ${CARD_CONTEXT_MAX} characters`);
  const filled = (k) => typeof merged[k] === 'string' && merged[k].trim();
  // A condition, a lawyer question and an owner task are no choice, but the owner still needs the why (audit gap 6).
  if (!CARD_TYPES.has(merged.type)) {
    if (!filled('context'))
      f.push(
        `a new ${merged.type} needs context (missing: context): what it is about, why it matters and what waits on it. ` +
          `Register it with ravenseat question ${id} --type ${merged.type} --text "<what must happen>" --context "<why, and what it affects>"`,
      );
    return f;
  }
  // No recommendation by design: the reason stands in for it, and there is nothing to follow for if_yes and if_no.
  const why = !filled('recommendation') && filled('no_recommendation_reason');
  const missing = CARD_REQUIRED.filter((k) => !filled(k) && !(why && ['if_yes', 'if_no', 'recommendation'].includes(k)));
  if (missing.length)
    f.push(
      `a new question needs the card fields (missing: ${missing.join(', ')}). Register it with ` +
        `ravenseat question ${id} --text "<the question in one sentence>" --category <${AC.KEYS.join('|')}> ` +
        `--context "<what it is about and why it came up now>" --if-yes "<what happens if the recommendation is followed>" ` +
        `--if-no "<what happens otherwise>" --recommendation "<one of the choices>" --choice "<a>" --choice "<b>" ` +
        '(in a JSON file: category, context, if_yes, if_no, recommendation, choices; when there truly is no ' +
        'recommendation, no_recommendation_reason "<why only the owner can judge it>" instead of recommendation)',
    );
  if (filled('if_yes') && filled('if_no') && sameText(merged.if_yes, merged.if_no))
    f.push('if_yes and if_no say the same: say what follows from the recommendation, and what follows from the other choice');
  if (filled('recommendation') && Array.isArray(merged.choices) && merged.choices.length)
    if (!merged.choices.some((c) => sameText(c, merged.recommendation)))
      f.push(`the recommendation must be one of the choices (${merged.choices.join(' / ')}), word for word`);
  return f;
}
/**
 * `after` (optional, PG-4 checkpoint, lib/checkpoint.js): the task ids the question waits for before the owner sees it.
 * While any of them is not done (or cancelled), the question is hidden: not on "Waiting on you", not in `decide`, and
 * resolve refuses it unless asked to answer early. A list of 1 to AFTER_MAX task ids.
 */
const AFTER_MAX = 20;
const AFTER_ID = /^[A-Za-z0-9ÆØÅæøå][A-Za-z0-9ÆØÅæøå._-]{0,59}$/;
/** The errors for an `after` value: a list of 1 to AFTER_MAX task ids, no two the same. */
function afterError(list) {
  const bad = [`after must be a list of 1-${AFTER_MAX} task ids (the tasks the question waits for)`];
  if (!Array.isArray(list) || !list.length || list.length > AFTER_MAX) return bad;
  if (list.some((x) => typeof x !== 'string' || !AFTER_ID.test(x))) return bad;
  if (new Set(list).size !== list.length) return ['after names the same task twice'];
  return [];
}
const QUESTION_MAX_TEXT = 4000;
/** The limits for `choices`: 2-4 options, each at most 60 characters (a button label, not an essay). */
const CHOICES_MIN = 2;
const CHOICES_MAX = 4;
const CHOICE_MAX_TEXT = 60;

/**
 * The errors for a `choices` value (setQuestion). A list of 2-4 strings, each non-empty after trim, at most
 * CHOICE_MAX_TEXT characters, without control characters, and no two the same (ignoring case and whitespace at the ends).
 * @returns {string[]} empty when the list is valid
 */
function choicesError(list) {
  if (!Array.isArray(list)) return [`choices must be a list of ${CHOICES_MIN}-${CHOICES_MAX} short texts`];
  const error = [];
  if (list.length < CHOICES_MIN || list.length > CHOICES_MAX)
    error.push(`choices must have ${CHOICES_MIN}-${CHOICES_MAX} entries (has ${list.length})`);
  const seen = new Set();
  list.forEach((c, i) => {
    const s = typeof c === 'string' ? c.trim() : '';
    if (!s) error.push(`choice ${i + 1} is empty (or not text)`);
    else if (s.length > CHOICE_MAX_TEXT)
      error.push(`choice ${i + 1} is longer than ${CHOICE_MAX_TEXT} characters`);
    else if (/[\u0000-\u001f\u007f]/.test(s)) error.push(`choice ${i + 1} has a control character`);
    else if (seen.has(s.toLowerCase())) error.push(`choice ${i + 1} is a duplicate ("${s}")`);
    seen.add(s.toLowerCase());
  });
  return error;
}

/** Is `choice` the recommended one? Only when the recommendation is exactly the choice's text (ignoring case). */
function isRecommendedChoice(q, choice) {
  const r = typeof q?.recommendation === 'string' ? q.recommendation.trim().toLowerCase() : '';
  return !!r && r === String(choice).trim().toLowerCase();
}

/**
 * The choices numbered, one line each ("1. Yes (recommended)"), for everything that prints a question for the
 * orchestrator or an agent. Empty list when the question has no choices.
 */
function choiceLines(q) {
  if (!Array.isArray(q?.choices)) return [];
  return q.choices.map((c, i) => `${i + 1}. ${c}${isRecommendedChoice(q, c) ? ' (recommended)' : ''}`);
}

/**
 * Finds the choice the owner picked: a number (1-based, "2") or the text of the choice (ignoring case). `q` is the
 * registered question. FR-140 (owner 17.12): on a question with no choices, `1` or a yes word picks its recommendation
 * (with `note`, one line saying so); any other pick, or no recommendation, keeps the error.
 * @returns {{ choice: string|null, error: string|null, note?: string }}
 */
function pickChoice(q, pick) {
  const list = Array.isArray(q?.choices) ? q.choices : [];
  const s = String(pick ?? '').trim();
  if (!list.length) {
    const rec = typeof q?.recommendation === 'string' ? q.recommendation.trim() : '';
    if (rec && NO_CHOICE_YES.has(s.toLowerCase()))
      return { choice: rec, error: null, note: `the question has no choices: --choice ${s} recorded its recommendation` };
    return { choice: null, error: 'the question has no choices: answer with --answer "..."' };
  }
  const numbered = list.map((c, i) => `${i + 1}. ${c}`).join(', ');
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    if (n >= 1 && n <= list.length) return { choice: list[n - 1], error: null };
    return { choice: null, error: `choice ${s} does not exist (${numbered})` };
  }
  const hit = list.find((c) => c.toLowerCase() === s.toLowerCase());
  return hit
    ? { choice: hit, error: null }
    : { choice: null, error: `unknown choice ${JSON.stringify(s)} (${numbered})` };
}

/** FR-140: the picks that take a no-choice question's recommendation (the owner's phone yes). */
const NO_CHOICE_YES = new Set(['1', 'yes', 'y', 'ja', 'ok', 'recommended', 'as recommended']);

/** The answer that is stored when the owner picks a choice: the choice's text, plus a free text note when one is given. */
function choiceAnswer(choice, note = null) {
  const n = note == null ? '' : String(note).trim();
  return n ? `${choice} (note: ${n})` : String(choice);
}

/** Valid id for an owner question: not empty, at most 300 characters, without control characters, whitespace at the ends or a leading "-". */
function validQuestionId(id) {
  const s = typeof id === 'string' ? id : '';
  return (
    s.length > 0 &&
    s.length <= 300 &&
    s.trim() === s &&
    !s.startsWith('-') &&
    !/[\u0000-\u001f\u007f]/.test(s)
  );
}

/**
 * Sets or updates owner questions (`queue.mjs question`, `question --file`, `add` with `{ tasks, question }`).
 * All or nothing: if one question is invalid, nothing is changed. A field that is not included is kept from before; `null`
 * removes source or choices, while recommendation, context, if_yes and if_no can only be replaced (CARD_KEEP). `added_at`
 * is set by the tool (the first time the question is registered).
 * `choices` (optional): 2-4 short answer options (choicesError); the texts are stored trimmed.
 * @param {object} queue the queue (changed when the error list is empty)
 * @param {Record<string, { type?: string, text?: string, recommendation?: string|null, context?: string|null, source?: string|null,
 *   choices?: string[]|null }>} input
 * The card fields (cardError): `category`, `if_yes` and `if_no` are checked on every write. `opts.strict` (the
 * `question` and `add` commands; the system builders pass it too, a test holds them to it) refuses a NEW plain question
 * without the full card, and a new condition, lawyer question or owner task without context; an update of an earlier
 * post is never refused for it. `opts.track` (set by the
 * tool from the branch it runs on, never from the input) records which track registered the question, so receive can
 * compare it with the report's ownerQuestions=<n>.
 * @returns {{ set: string[], error: string[] }}
 */
function setQuestion(queue, input, now = new Date().toISOString(), { strict = false, track = null } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    return { set: [], error: ['question must be an object: { "<id>": { type, text, … } }'] };
  const error = [];
  const newOnes = {};
  for (const [id, s] of Object.entries(input)) {
    if (!s || typeof s !== 'object' || Array.isArray(s)) {
      error.push(`${id}: must be an object { type, text, recommendation?, context?, source?, choices? }`);
      continue;
    }
    const f = [];
    // A NEW question must have a strict id (QUESTION_ID_PATTERN), so free text never becomes a "question". A
    // question that is already registered can still be updated (validQuestionId).
    if (!validQuestionId(id) || (!queue.question?.[id] && !QUESTION_ID_PATTERN.test(id)))
      f.push('invalid id');
    const unknown = Object.keys(s).filter((k) => !QUESTION_FIELD.has(k));
    if (unknown.length) f.push(`unknown field ${unknown.join(', ')}`);
    const previous = queue.question?.[id] ?? {};
    const type = s.type ?? previous.type ?? 'question';
    if (!QUESTION_TYPES.includes(type)) f.push(`type must be ${QUESTION_TYPES.join(', ')}`);
    // Q-FREEZE (PL-FINDING-17): a resolved question keeps the text the owner answered, so the answer never stands under
    // a question the owner did not see. The same text (case and whitespace aside) keeps the stored one.
    const answered = typeof previous.text === 'string' && ((queue.resolved ?? []).includes(id) || Object.hasOwn(queue.resolutions ?? {}, id));
    if (answered && s.text != null && !sameText(s.text, previous.text))
      f.push('is resolved: its text cannot change (the owner answered that text); register a new question with its own id instead');
    const text = answered ? previous.text : (s.text ?? previous.text);
    if (typeof text !== 'string' || !text.trim()) f.push('text missing');
    for (const k of ['text', 'recommendation', 'context', 'source']) {
      const v = s[k];
      if (v != null && (typeof v !== 'string' || v.length > QUESTION_MAX_TEXT))
        f.push(`${k} must be text (at most ${QUESTION_MAX_TEXT} characters)`);
    }
    if (s.why_now != null && (typeof s.why_now !== 'string' || s.why_now.length > WHY_NOW_MAX))
      f.push(`why_now must be at most ${WHY_NOW_MAX} characters of text`);
    if (s.choices != null) f.push(...choicesError(s.choices));
    if (s.after != null) f.push(...afterError(s.after));
    for (const k of CARD_KEEP) {
      const had = typeof previous[k] === 'string' && previous[k].trim();
      const v = s[k];
      if (had && v !== undefined && (v == null || (typeof v === 'string' && !v.trim())))
        f.push(`${k} cannot be removed: replace it with a new text (ravenseat question ${id} --${k.replace('_', '-')} "…")`);
    }
    const pick = (k) => (s[k] !== undefined ? s[k] : previous[k]);
    const merged = { type, choices: pick('choices') };
    for (const k of ['recommendation', 'context', 'category', 'if_yes', 'if_no', 'no_recommendation_reason']) merged[k] = pick(k);
    f.push(...cardError(id, s, merged, { strict, isNew: !queue.question?.[id] }));
    if (f.length) {
      error.push(`${id}: ${f.join('; ')}`);
      continue;
    }
    const fresh = { type, text: text.trim() };
    for (const k of ['recommendation', 'context', 'source', 'category', 'if_yes', 'if_no', 'no_recommendation_reason', 'why_now']) {
      const v = s[k] !== undefined ? s[k] : previous[k];
      if (typeof v === 'string' && v.trim()) fresh[k] = v.trim();
    }
    // A recommendation makes the reason for having none moot.
    if (fresh.recommendation) delete fresh.no_recommendation_reason;
    const choices = s.choices !== undefined ? s.choices : previous.choices;
    if (Array.isArray(choices) && choices.length) fresh.choices = choices.map((c) => String(c).trim());
    const after = s.after !== undefined ? s.after : previous.after;
    if (Array.isArray(after) && after.length) fresh.after = [...after];
    // Who registered it: the tool's word (the branch), kept from the first registration.
    const by = previous.track ?? track;
    if (typeof by === 'string' && by) fresh.track = by;
    fresh.added_at = previous.added_at ?? now;
    newOnes[id] = fresh;
  }
  if (error.length) return { set: [], error };
  queue.question = { ...(queue.question ?? {}), ...newOnes };
  return { set: Object.keys(newOnes), error: [] };
}

/** AUD-B3-5 (B13): operational question ids (awayMode ask-<n>, awayStops stop-<...>, Q-<id>-FILES): no decision log row. */
const OPERATIONAL_ID = /^(?:ask-\d+|stop-.+|Q-.+-FILES)$/;

/**
 * `queue.mjs resolve <id…> [--answer "…"] [--choice <n|text>] [--by "…"]`: the ids are put in `resolved` (as before) and in
 * `resolutions` with time, answer and who. Without an answer an earlier resolution is kept unchanged (time and answer are never
 * lost); a new answer replaces it and must be entered in the decision log again (`logged: false`). An empty answer (`--answer ""`)
 * is refused: then everything stops. `choice` picks one of the question's choices (pickChoice; exactly one id): the stored answer is
 * the choice's text, with `answer` as a note when given (choiceAnswer).
 * @returns {{ resolved: string[], error: string[], answer: string|null }} `answer` = the answer that was stored
 */
function resolve(queue, ids, { answer = null, choice = null, by = null, early = false, now = new Date().toISOString() } = {}) {
  const list = [...new Set(ids ?? [])];
  const error = list
    .filter((id) => !validQuestionId(id))
    .map((id) => `invalid question id ${JSON.stringify(id)}`);
  if (!list.length) error.push('resolve requires at least one question id');
  // A checkpoint (PG-4, `after`) is answered once its stage is done: before that the owner has not seen the result it
  // asks about. `early` (resolve --early) answers it anyway.
  if (!early)
    for (const id of list) {
      const pending = questionHidden(queue, id) ? questionPending(queue, id) : [];
      if (pending.length)
        error.push(
          `${id} opens when ${pending.join(', ')} ${pending.length === 1 ? 'is' : 'are'} done (its stage); answer it then, ` +
            'or now with --early',
        );
    }
  let s = answer == null ? null : String(answer).trim();
  let note = null;
  if (choice != null) {
    // A choice belongs to one question: picking "2" for several at once would be a guess.
    if (list.length !== 1) error.push('--choice takes exactly one question id');
    else {
      const p = pickChoice(queue.question?.[list[0]], choice);
      if (p.error) error.push(`${list[0]}: ${p.error}`);
      else {
        // FR-140: a no-choice question's recommendation picked with --choice 1 or yes keeps one note line with it.
        note = p.note ? `${list[0]}: ${p.note}` : null;
        s = choiceAnswer(p.choice, s || (p.note ?? null));
      }
    }
  } else if (answer != null && !s)
    error.push('the answer is empty: write the answer, or how the condition is fulfilled');
  if (error.length) return { resolved: [], error, answer: null };
  queue.resolved = [...new Set([...(queue.resolved ?? []), ...list])];
  const resolutions = { ...(queue.resolutions ?? {}) };
  for (const id of list) {
    if (resolutions[id] && s == null) continue;
    // HOLD-ANSWER-1: the commit each task that holds its merge on this question had delivered when it was answered, so
    // "Change it" keeps holding that commit (conflicts.js mergeWaits). Left out when no delivery is known.
    const tips = (queue.tasks ?? [])
      .filter((o) => !['done', 'cancelled'].includes(o?.status) && Array.isArray(o?.merge_waiting_on) && o.merge_waiting_on.includes(id))
      .map((o) => [o.id, require('../batchMerge.js').receivedTip(o)])
      .filter(([, tip]) => tip);
    resolutions[id] = { time: now, answer: s, by: by ? String(by).trim() || null : null, ...(tips.length ? { tips: Object.fromEntries(tips) } : {}) };
    // AUD-B3-5 (B13): an operational answer (an away line ask-<n>, an away stop stop-<...>, a files question
    // Q-<id>-FILES) is no product decision: it is logged at once, so it never waits in "not in the decision log yet"
    // and the archive can take it.
    if (s != null) resolutions[id].logged = OPERATIONAL_ID.test(id);
  }
  queue.resolutions = resolutions;
  return { resolved: list, error: [], answer: s, unblocked: closeAnsweredBlocks(queue, { now }), ...(note ? { note } : {}) };
}

/**
 * Closes each open track-question or owner-question block whose registered questions are all resolved (mutates the
 * tasks). Before, only `resume` closed it, so an answered PARTIAL track sat in review with an open block and fell out
 * of decide, pulse and merge until someone remembered it (REVIEW-PILE 11.12). The task is then ready for the
 * orchestrator: pulse-check lists it as RESUME.
 * @returns {string[]} the ids of the tasks whose block was closed
 */
function closeAnsweredBlocks(queue, { now = new Date().toISOString() } = {}) {
  const M = require('./monitor.js');
  const resolved = new Set(queue?.resolved ?? []);
  const out = [];
  for (const o of queue?.tasks ?? []) {
    if (['done', 'cancelled', 'external'].includes(o.status)) continue;
    const open = M.openBlockOf(o);
    if (!open || (open.code !== 'track-question' && open.code !== 'owner-question')) continue;
    // A hold set by hand (`ravenseat block`) waits for the one who set it: no question stands in for it.
    if (open.by_hand) continue;
    // U2 (audit P0-4.2): free text the track asked beside its registered questions (unfilled) is answered only with the
    // track answer, so the block stays open for it; closed, the free-text question fell out of decide.
    if (open.code === 'track-question' && Number(open.unfilled) > 0) continue;
    // U2 (audit P0-4.1): an owner-question block opened before it carried `registered` (fix-round cap, plateau, gate
    // cannot run) names its question only on waiting_on; those registered questions stand in, so it still closes.
    const reg = Array.isArray(open.registered)
      ? open.registered
      : open.code === 'owner-question'
        ? (o.waiting_on ?? []).filter((id) => queue.question?.[id])
        : [];
    if (!reg.length || !reg.every((id) => resolved.has(id))) continue;
    M.closeBlock(o, { now: Date.parse(now) });
    out.push(o.id);
  }
  return out;
}

/** Resolutions with an answer that is not entered in the decision log yet (the orchestrator enters them and runs --mark-logged). */
function unlogged(queue) {
  return Object.entries(queue.resolutions ?? {})
    .filter(([, a]) => a && a.answer != null && a.logged !== true)
    .map(([sp, a]) => ({ sp, ...a }))
    .sort((x, y) => String(x.time).localeCompare(String(y.time)) || x.sp.localeCompare(y.sp));
}

/**
 * `queue.mjs resolutions --mark-logged <id…>`: the answers are entered in the decision log. All or nothing (unknown id or
 * a resolution without an answer gives an error).
 * @returns {{ marked: string[], error: string[] }}
 */
function markLogged(queue, ids) {
  const list = [...new Set(ids ?? [])];
  const error = [];
  if (!list.length) error.push('--mark-logged requires at least one question id');
  for (const id of list) {
    const a = queue.resolutions?.[id];
    if (!a) error.push(`${id} is not resolved with a timestamp (ravenseat resolve ${id} --answer "…")`);
    else if (a.answer == null) error.push(`${id} has no answer to enter`);
  }
  if (error.length) return { marked: [], error };
  queue.resolutions = { ...queue.resolutions };
  for (const id of list) queue.resolutions[id] = { ...queue.resolutions[id], logged: true };
  return { marked: list, error: [] };
}

/**
 * Overview for `queue.mjs question`: each question that is registered or that a task waits on, with the text (or
 * null when it is missing), whether it is resolved, and how many pending tasks wait directly on it. Open ones first
 * (most pending first), then resolved ones.
 */
function questionOverview(queue) {
  const resolved = new Set(queue.resolved ?? []);
  const waiting = new Map();
  for (const o of queue.tasks ?? []) {
    if (o.status === 'waiting' || o.status === 'proposed') {
      for (const sp of o.waiting_on ?? []) {
        if (!waiting.has(sp)) waiting.set(sp, []);
        if (o.status === 'waiting' && !waiting.get(sp).includes(o.id)) waiting.get(sp).push(o.id);
      }
    }
    if (!['done', 'cancelled', 'external'].includes(o.status)) {
      for (const sp of o.merge_waiting_on ?? []) {
        if (!waiting.has(sp)) waiting.set(sp, []);
        if (!waiting.get(sp).includes(o.id)) waiting.get(sp).push(o.id);
      }
    }
  }
  const ids = new Set([...Object.keys(queue.question ?? {}), ...waiting.keys()]);
  return [...ids]
    .map((sp) => {
      const q = queue.question?.[sp];
      return {
        sp,
        type: q?.type ?? 'question',
        text: q?.text ?? null,
        recommendation: q?.recommendation ?? null,
        context: q?.context ?? null,
        source: q?.source ?? null,
        choices: Array.isArray(q?.choices) ? q.choices : [],
        // The card fields (section 6.1); an old post is "uncategorized" and has no if_yes or if_no.
        category: require('../askCatalog.js').categoryOf(q),
        if_yes: q?.if_yes ?? null,
        if_no: q?.if_no ?? null,
        // Why there is no recommendation (audit gap 5), or null.
        no_recommendation_reason: q?.no_recommendation_reason ?? null,
        // Why the owner is asked now (OQ-WHYNOW, optional), or null.
        why_now: q?.why_now ?? null,
        resolved: resolved.has(sp),
        answer: queue.resolutions?.[sp]?.answer ?? null,
        tasks: waiting.get(sp) ?? [],
        // PG-4: a checkpoint waiting for its stage is not shown to the owner yet; the tasks it waits for.
        hidden: questionHidden(queue, sp),
        opens_after: questionPending(queue, sp),
        // ASK-ONCE-1: the track's own questions this one is shown after.
        asks_first: resolved.has(sp) ? [] : trackAsksFirst(queue, sp),
      };
    })
    .sort(
      (x, y) =>
        Number(x.resolved) - Number(y.resolved) ||
        y.tasks.length - x.tasks.length ||
        x.sp.localeCompare(y.sp),
    );
}

/**
 * CLI-QUESTION-READ-1: one question for `ravenseat question <id>`: its row as in questionOverview, the stored fields (null
 * when it has no text registered) and its resolution (null when there is none). null for an id nothing in the queue
 * knows: no question, no answer, and no task waits on it. Pure.
 * @returns {{ row: object, stored: object|null, resolution: object|null }|null}
 */
function lookupQuestion(queue, id) {
  const own = (o) => (Object.hasOwn(o ?? {}, id) ? (o[id] ?? null) : null);
  const stored = own(queue.question);
  const resolution = own(queue.resolutions);
  const resolved = !!resolution || (queue.resolved ?? []).includes(id);
  const row = questionOverview(stored || !resolved ? queue : { ...queue, question: { ...queue.question, [id]: null } }).find((r) => r.sp === id);
  return row ? { row: { ...row, resolved }, stored, resolution } : null;
}

/** A stage task counts as finished when done or cancelled, or when it is no longer in the list (archived). */
const FINISHED = new Set(['done', 'cancelled']);

/**
 * The tasks in a question's `after` (PG-4) that are not finished yet, in the order given. Empty for a question without
 * `after`.
 */
function questionPending(queue, sp) {
  const q = Object.hasOwn(queue?.question ?? {}, sp) ? queue.question[sp] : null;
  if (!Array.isArray(q?.after) || !q.after.length) return [];
  // The withIndex map when one is open (projects.js indexFor), else a new one: no map per question in a loop (audit 11.12).
  const tasks = queue?.tasks ?? [];
  const ix = require('./projects.js').indexFor(tasks);
  const perId = ix ? (ix.perId ??= new Map(tasks.map((o) => [o.id, o]))) : new Map(tasks.map((o) => [o.id, o]));
  return q.after.filter((id) => {
    const o = perId.get(id);
    return o != null && !FINISHED.has(o.status);
  });
}

/**
 * ASK-ONCE-1 (FR-235): the open questions a task's own track asked, in any round (a new round does not wait for an older
 * question), when `sp` is that task's fix-round question about an architecture or security-design finding. A track and its
 * reviewer often report the same gap, so the owner sees one question at a time: the fix-round question is registered at
 * once and shows by itself when these are answered. While it waits, --reject or --task on the finding does not take it
 * away (doneCheck.js askCapQuestion leaves out `early`). The texts are not compared. Only type question counts, and never
 * a checkpoint (`after`) or one of the task's round questions (`sp` too: with the task's id as its track it waited for
 * itself, and nobody saw it). Empty, so `sp` shows, for any other question and for a list that cannot be read. Pure.
 * @returns {string[]} their ids
 */
function trackAsksFirst(queue, sp) {
  const list = queue?.question ?? {};
  const q = Object.hasOwn(list, sp) ? list[sp] : null;
  const id = /^fix-round cap \((.+)\)$/.exec(q?.source ?? '')?.[1];
  const DC = require('../doneCheck.js');
  if (!id || !(queue.tasks ?? []).some((x) => x?.id === id) || !DC.askedAbout(q).length) return [];
  const leave = new Set([...(queue.resolved ?? []), ...DC.roundQuestionIds(queue, id)]);
  return registeredQuestions(queue, id, 0).registered.filter((x) => !leave.has(x) &&(list[x].type ?? 'question') === 'question' && !list[x].after);
}

/**
 * Is the question hidden from the owner? Only an unresolved one: with `after` while one of those tasks is still open
 * (PG-4), or a fix-round question while the task's own track asks first (trackAsksFirst). The one display rule: "Waiting
 * on you", `decide`, the pulse and the open-question lists leave it out until then.
 */
function questionHidden(queue, sp) {
  if ((queue?.resolved ?? []).includes(sp)) return false;
  return questionPending(queue, sp).length > 0 || trackAsksFirst(queue, sp).length > 0;
}

/** The ids a task waits on that have no text in `question` (add warns about them). */
function questionWithoutText(tasks, queue) {
  const out = new Set();
  for (const o of tasks)
    for (const sp of o.waiting_on ?? []) if (!queue.question?.[sp]?.text) out.add(sp);
  return [...out];
}

// ---- An owner answer cannot be lost -----------------------------------------------
//
// A task stayed blocked even though the owner had answered twice: `waiting_on` had free text instead of a registered
// question id, so the question did not exist in `question`, was never shown in "Waiting on you", and `resolve` could not hit
// it. Three measures: (1) add and edit refuse a new waiting_on id that is not registered (waitingOnError), (2) fill, show and
// state list loose waits (resolveWaits), (3) resolve with an answer writes the answer into the mission (ownerAnswerBonus).

/** Strict id for an owner question: letters (including Nordic letters), digits, ".", "_" and "-", at most 40 characters, without whitespace. */
const QUESTION_ID_PATTERN = /^[A-Za-z0-9\u00C6\u00D8\u00C5\u00E6\u00F8\u00E5][A-Za-z0-9\u00C6\u00D8\u00C5\u00E6\u00F8\u00E5._-]{0,39}$/;

/**
 * Receive (section 6.3 of plans/autonomi-nivaa-utredning.md): the open questions a track registered with
 * `ravenseat question` (setQuestion records `track` from the branch), against the `ownerQuestions=<n>` it reported.
 * What it said it asked beyond those was written as free text: `unfilled`. Never below 0; a count that is not a number is 0.
 * @returns {{ registered: string[], unfilled: number }}
 */
function registeredQuestions(queue, trackId, count) {
  const registered = Object.entries(queue?.question ?? {})
    .filter(([, q]) => q && q.track === trackId)
    .map(([sp]) => sp)
    .sort();
  const n = Number.isFinite(Number(count)) ? Number(count) : 0;
  return { registered, unfilled: Math.max(0, n - registered.length) };
}

/**
 * TRACK-ENDQ-1 fix round 2: the registered questions of the task's current round, split into open and answered. A question
 * counts for the round when it was added (added_at) or resolved (resolutions[q].time) at or after the current attempt's
 * start (reserved, else started, else the task's started); registeredQuestions returns every question with the track id,
 * also the ones an earlier round asked. No start time: every question counts (as before). One helper for receive
 * (cli/merge/receive.mjs) and the pulse-check ENDED line (cli/pulse/collect.mjs endedItems).
 * @returns {{ mine: string[], open: string[], answered: string[] }}
 */
function roundQuestions(queue, o, registered) {
  const at = require('./attempt.js').current(o);
  const from = Date.parse(at?.reserved ?? at?.started ?? o?.started ?? '');
  const undated = !Number.isFinite(from);
  const after = (t) => {
    const ms = Date.parse(t ?? '');
    return Number.isFinite(ms) && ms >= from;
  };
  const inRound = (q) =>
    undated || after(queue?.question?.[q]?.added_at) || after(queue?.resolutions?.[q]?.time);
  const resolved = new Set(queue?.resolved ?? []);
  const mine = (registered ?? []).filter(inRound);
  return { mine, open: mine.filter((q) => !resolved.has(q)), answered: mine.filter((q) => resolved.has(q)) };
}

/**
 * The one line receive prints when a track asked in free text, or null when every question was registered. `stop`
 * (audit gap 1, receiveChecks.unregisteredQuestions): the STOP line that sends the delivery back, with the exact
 * command and every card field, so the track registers each question and the owner never gets a card with no advice.
 * Otherwise the NOTE (the setting off).
 */
function registeredQuestionNote(trackId, { registered = [], unfilled = 0 } = {}, ravenseat = 'ravenseat', { stop = false } = {}) {
  if (!unfilled) return null;
  if (stop) {
    const asked = registered.length + unfilled;
    return (
      `STOP: ${trackId} said it asked ${asked} owner question${asked === 1 ? '' : 's'} but registered ${registered.length} (${unfilled} missing), ` +
      `so the delivery goes back as a fix round. For each missing question, the track runs ${ravenseat} question <id> --text "<the question>" ` +
      `--category <key> --context "<what it is about, why now, what is affected>" --if-yes "<what follows>" --if-no "<what follows>" ` +
      `--recommendation "<one of the choices>" --choice "<A>" --choice "<B>", then delivers again.`
    );
  }
  const what = unfilled === 1 ? '1 owner question' : `${unfilled} owner questions`;
  return (
    `NOTE: ${trackId} asked ${what} as free text instead of registering ${unfilled === 1 ? 'it' : 'them'} with ${ravenseat} question. ` +
    `The card says "Not filled in by the agent" (no category, context or consequence).` +
    (registered.length ? ` Registered: ${registered.join(', ')}.` : '')
  );
}

/** Is the question registered so that the owner can answer it (text and type in `question`)? */
function questionRegistered(queue, sp) {
  const q = Object.hasOwn(queue?.question ?? {}, sp) ? queue.question[sp] : null;
  return !!(q && typeof q.text === 'string' && q.text.trim() && q.type);
}

/**
 * The errors for `waiting_on` on a task (add and edit; all or nothing in the caller). Each id that is not in
 * `earlier` (the task's waiting_on before the change) must match QUESTION_ID_PATTERN and be registered in `queue.question`
 * with text and type. `queue.question` should already contain the questions that are registered in the same call (the add form
 * { tasks, question }). Waits that were already there are not refused (they show as loose waits instead).
 * @returns {string[]}
 */
function waitingOnError(o, queue, { earlier = [], earlierMerge = [] } = {}) {
  const error = [];
  for (const [field, prev] of [
    ['waiting_on', earlier],
    ['merge_waiting_on', earlierMerge],
  ]) {
    const list = o?.[field];
    if (list == null || !Array.isArray(list)) continue;
    const from = new Set(prev ?? []);
    for (const sp of list) {
      if (from.has(sp)) continue;
      if (typeof sp !== 'string' || !QUESTION_ID_PATTERN.test(sp))
        error.push(
          `${field} ${JSON.stringify(sp)} is not a question id (letters, digits, ".", "_", "-", at most 40 characters, ` +
            'no whitespace). Register the question with an id and text, and wait on the id',
        );
      else if (!questionRegistered(queue, sp))
        error.push(
          `${field} ${sp} is not registered with text and type: add it under "question" in the add file, or first ` +
            `ravenseat question ${sp} --text "…" --type <${QUESTION_TYPES.join('|')}>`,
        );
    }
  }
  return error;
}

/**
 * Loose waits: tasks (waiting or proposed) that wait on something the owner cannot answer, or that are blocked by
 * a question that has been answered. `reason`: `freeText` (the id does not match QUESTION_ID_PATTERN), `unregistered` (no
 * text and type in `question`), or `resolved-blocks` (the answer is in `resolutions`, but the id is missing in `resolved`,
 * which is what the blockers read; should not be able to happen). A resolved question without text does not block and is not included.
 * @returns {{ id: string, status: string, sp: string, reason: string }[]}
 */
function resolveWaits(queue) {
  const resolved = new Set(queue?.resolved ?? []);
  const out = [];
  for (const o of queue?.tasks ?? []) {
    const lists = [];
    if (o.status === 'waiting' || o.status === 'proposed') lists.push(...(Array.isArray(o.waiting_on) ? o.waiting_on : []));
    if (!['done', 'cancelled', 'external'].includes(o.status)) {
      lists.push(...(Array.isArray(o.merge_waiting_on) ? o.merge_waiting_on : []));
    }
    for (const sp of [...new Set(lists)]) {
      if (resolved.has(sp)) continue;
      let reason = null;
      if (Object.hasOwn(queue.resolutions ?? {}, sp)) reason = 'resolved-blocks';
      else if (typeof sp !== 'string' || !QUESTION_ID_PATTERN.test(sp)) reason = 'freeText';
      else if (!questionRegistered(queue, sp)) reason = 'unregistered';
      if (reason) out.push({ id: o.id, status: o.status, sp: String(sp), reason });
    }
  }
  return out;
}

/**
 * The WARNING lines for loose waits (fill, show). Empty list when there are none. `max` limits the detail lines.
 * @param {{ id: string, status: string, sp: string, reason: string }[]} list resolveWaits(queue)
 */
function resolveWaitsLines(list, { max = 10 } = {}) {
  if (!list?.length) return [];
  const what = {
    freeText: 'free text, not a question id: register a question and switch to the id',
    unregistered: 'unregistered: ravenseat question <id> --text "…" --type <type>',
    'resolved-blocks': 'answered, but not in resolved: ravenseat resolve <id> again',
  };
  const taskIds = new Set(list.map((x) => x.id));
  return [
    `NOTICE: ${list.length} loose wait(s) in ${taskIds.size} task(s) (the owner does not see them in "Waiting on you", ` +
      'or an answer blocks anyway):',
    ...list
      .slice(0, max)
      .map(
        (x) =>
          `  ${x.id} (${x.status}) waiting on "${cutText(x.sp, 70)}": ${what[x.reason] ?? x.reason}`,
      ),
    ...(list.length > max
      ? [`  +${list.length - max} more (ravenseat state, the field resolveWaits)`]
      : []),
  ];
}

/**
 * Resolve with an answer writes the answer into the mission: a bonus "OWNER_ANSWER <sp> (<date>): <answer>" on each task that
 * waits on the question and is not done, cancelled or external (same mechanism as `queue.mjs edit --bonus`, so
 * the track block and the prompt get the decision). Idempotent: if the same answer for the same question is already there, it is
 * not added again. Without an answer nothing happens. Mutates the queue. A hook's answer (opts.by hook:<name>) is written
 * as "HOOK_ANSWER <sp> (hook:<name>): <answer>" instead, so a mission never shows it as the owner's word. The owner's answer
 * from a chat (the resolution has `via`, PLUGIN-INBOX-1) is "OWNER_ANSWER <sp> (<date>, chat): <answer>" on one line, which
 * the grant rules leave out (autoAgreed.js chatAnswer). The same answer given on the board later is a new line.
 * @returns {{ id: string, sp: string }[]} the additions that were made
 */
/**
 * The question ids a track registered on its track-question or owner-question blocks (open or closed). A track's
 * question lives there, not in waiting_on, so without this an answer to it never reached the mission (audit P0-1, 11.12).
 */
function registeredOn(o) {
  const out = new Set();
  for (const b of Array.isArray(o?.blocks) ? o.blocks : [])
    if (b && (b.code === 'track-question' || b.code === 'owner-question') && Array.isArray(b.registered))
      for (const id of b.registered) out.add(id);
  return out;
}

/**
 * PACK-AGE-1: " [part A]" when only some parts of a pack asked the question `sp`, so its answer is never read as the
 * whole pack's. '' for a task that is not a pack, and when every part (or none that is known) asked it.
 */
function partNote(o, sp, tasks = []) {
  const ids = require('./batch.js')
    .packParts(o, tasks)
    .filter((p) => [...(p.waiting_on ?? []), ...(p.merge_waiting_on ?? []), ...registeredOn(p)].includes(sp))
    .map((p) => p.id);
  return ids.length && ids.length < o.merged_from.length ? ` [part ${ids.join(', ')}]` : '';
}

function ownerAnswerBonus(queue, ids, answer, now = new Date().toISOString(), { by = null } = {}) {
  const s = answer == null ? '' : String(answer).trim();
  if (!s) return [];
  const date = String(now).slice(0, 10);
  // HOOKS-3: an answer a user hook gave (by hook:<name>) is never written as the owner's: HOOK_ANSWER, with the hook.
  const hook = typeof by === 'string' && /^hook:\S/.test(by) ? by : null;
  const head = (sp) => (hook ? `HOOK_ANSWER ${sp} (${hook})` : `OWNER_ANSWER ${sp} (${date})`);
  const { chatAnswer, isChatAnswer } = require('../autoAgreed.js');
  const added = [];
  for (const sp of [...new Set(ids ?? [])]) {
    const chat = !hook && !!queue?.resolutions?.[sp]?.via;
    const line = chat ? chatAnswer(sp, date, s) : `${head(sp)}: ${s}`;
    const said = line.slice(line.indexOf('): '));
    for (const o of queue?.tasks ?? []) {
      if (['done', 'cancelled', 'external'].includes(o.status)) continue;
      if (!(o.waiting_on ?? []).includes(sp) && !(o.merge_waiting_on ?? []).includes(sp) && !registeredOn(o).has(sp)) continue;
      const fromFor = (Array.isArray(o.bonus) ? o.bonus : []).some(
        (t) =>
          typeof t?.text === 'string' &&
          t.text.startsWith(hook ? `${head(sp)}: ` : `OWNER_ANSWER ${sp} (`) &&
          t.text.endsWith(said) &&
          (chat || !isChatAnswer(t.text)),
      );
      if (fromFor) continue;
      if (!addToBonus(o, line, now)) added.push({ id: o.id, sp });
    }
  }
  return added;
}

/**
 * The block in the track file with the owner's answer to what the task waited on (`waiting_on` that is resolved), so the track sees
 * the decision and does not build without it. null when the task did not wait on anything resolved.
 * An answer from before the task was added (or without a time) was given to something else: it is background, without the
 * mark (the rule of missionOverrides, logic/results.js). A rest task (split_from) keeps the answers of its original, and a
 * task without added_at (an old one) keeps them all. A pack counts from its oldest part (logic/batch.js workAddedAt).
 */
function answerBlock(o, queue, { mark = null } = {}) {
  const resolved = new Set(queue.resolved ?? []);
  const sp = [...new Set([...(o.waiting_on ?? []), ...registeredOn(o)])].filter((x) => resolved.has(x));
  if (!sp.length) return null;
  const added = o.split_from ? NaN : require('./batch.js').workAddedAt(o, queue.tasks ?? []);
  const earlier = (id) => {
    const answered = Date.parse(queue.resolutions?.[id]?.time ?? '');
    return Number.isFinite(added) && (!Number.isFinite(answered) || answered < added);
  };
  const line = (id) => {
    const q = queue.question?.[id];
    const a = queue.resolutions?.[id];
    const what = `${partNote(o, id, queue.tasks ?? [])}${q?.text ? ` (${q.type ?? 'question'}): "${q.text}"` : ''}`;
    if (a?.answer == null)
      return `- ${id}${what} Resolved${a?.time ? ` ${utcText(a.time)}` : ''}, but the answer is not in the queue: see the decision log.`;
    const word = q?.type === 'condition' || q?.type === 'lawyer' ? 'Fulfilled' : 'Answer';
    return `- ${id}${what} ${word}: "${a.answer}" (${a.by ?? '?'}, ${utcText(a.time)}).`;
  };
  const binding = sp.filter((id) => !earlier(id));
  const before = sp.filter(earlier);
  const out = [];
  if (binding.length)
    out.push(
      require('../ownerMark.js').tag(
        '**Owner answer to what the task waited on** (binding; from `ravenseat resolve`, entered in the decision log by the orchestrator):',
        mark,
      ),
      ...binding.map(line),
    );
  if (before.length)
    out.push(
      ...(out.length ? [''] : []),
      '**Answered before this task was added** (background, not binding: it was given to something else, and the mission text decides):',
      ...before.map(line),
    );
  return out.join('\n');
}

// ---- Migration block as text (common for start and pick) ------------------------------------------------------

/** "3450–3459" from { from, to }, or null when the task has no migrations. */
function migrBlockText(b) {
  if (b?.from == null) return null;
  return `${b.from}–${b.to}`;
}

module.exports = {
  MAX_OPEN_PER_TRACK,
  asTrackProposal,
  trackLimitError,
  isAgentSource,
  statusAtAdd,
  approve,
  QUESTION_TYPES,
  CARD_CONTEXT_MAX,
  CARD_IF_MAX,
  validQuestionId,
  setQuestion,
  choicesError,
  isRecommendedChoice,
  choiceLines,
  pickChoice,
  choiceAnswer,
  resolve,
  closeAnsweredBlocks,
  unlogged,
  markLogged,
  questionOverview,
  questionWithoutText,
  questionPending,
  questionHidden,
  trackAsksFirst,
  lookupQuestion,
  AFTER_MAX,
  QUESTION_ID_PATTERN,
  questionRegistered,
  registeredQuestions,
  roundQuestions,
  registeredQuestionNote,
  waitingOnError,
  resolveWaits,
  resolveWaitsLines,
  ownerAnswerBonus,
  partNote,
  answerBlock,
  migrBlockText,
};
