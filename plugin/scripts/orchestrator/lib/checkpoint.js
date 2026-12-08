// =============================================================
// checkpoint.js: staged queueing with a checkpoint question (PG-4 of plans/plan-gate-vurdering-2026-11-21.md, owner
// decision 2026-11-21: all eight questions as recommended).
//
// WHY: a large plan went into the queue as fifteen startable tracks before anyone had tried to shoot the idea down. PG-4
// queues stage 1 (1-2 tracks, a thin slice or a spike, with `risk_first` set) and the rest waiting on ONE registered
// question, CP-<plan>, of type condition: "The first part is done. Success measure: …. Continue, adjust or stop?". The rest is
// queued, not held back in a note, so the forecast, the graph and a one-answer start all keep working (owner question 3).
//
// The parts:
//   checkpointSetup(cfg)     plans.checkpoint: off / offer (default) / always. A bad value falls back to offer.
//   stagingOffer(...)        should /add-to-queue stage this? A gated plan (size L or XL, or a sensitive zone,
//                            planGate.needWhy) is offered staging as the recommended answer (offer) or staged without a
//                            question (always). "Smallest version first" (the PG-2 answer) is staged without asking
//                            again: the user already chose it. off: never staged, as before.
//   checkpointQuestion(...)  the question to register with the add: id CP-<plan> (CP-<first stage task> without a plan),
//                            type condition, choices Continue / Adjust / Stop, Continue recommended, and `after` = the
//                            stage-1 tasks. `after` keeps it hidden until they are done (lib/logic/questions.js
//                            questionHidden), so the owner is asked about a result only once the result exists.
//   ownerChoice(...)         after resolve: Continue lets the rest start (resolve and the OWNER_ANSWER bonus already do
//                            that); Adjust parks the rest for a rewrite of their missions (the triage rewrite path);
//                            Stop parks them too, with a reason that says to cancel them. Cancelling is the owner's
//                            act, never automatic.
//
// Why the default is offer: the rest waits for one owner answer, and that stops work, so the owner rule says it is
// never applied silently. Offered as the recommended answer for gated plans, chosen per plan; nothing holds without
// that choice. always is for an owner who wants every large plan staged.
//
// The plan tolerance (TOL-1, lib/planTolerance.js) uses the same question path: toleranceQuestion builds its TOL-<plan>
// question ("Continue (raise to L)", "Cut scope", "Stop"), and ownerChoice answers it like a checkpoint: Continue lets
// the held tasks start, Cut scope parks them for a rewrite (as Adjust), Stop parks them.
//
// Pure apart from ownerChoice, which changes the queue it is given (the caller holds the lock). Used by cli/plans.mjs
// (`plan checkpoint`), cli/owner.mjs (resolve) and lib/planTolerance.js. Tested in lib/__tests__/planCheckpoint.test.ts,
// planCheckpointCli.test.ts and planTolerance.test.ts.
// =============================================================
'use strict';

const G = require('./planGate.js');

const MODES = Object.freeze(['off', 'offer', 'always']);
const STANDARD = Object.freeze({ mode: 'offer' });
/** The answer options, Continue first (the recommendation). Each fits a button (logic/questions.js choicesError). */
const CHOICES = Object.freeze(['Continue', 'Adjust', 'Stop']);
/** The prefix of a checkpoint question id. */
const PREFIX = 'CP-';
/** The longest question id the queue takes (logic/questions.js QUESTION_ID_PATTERN). */
const ID_MAX = 40;

const isObject = (v) => v != null && typeof v === 'object' && !Array.isArray(v);

/** plans.checkpoint from the configuration, with its own fallback. */
function checkpointSetup(cfg = {}) {
  const plans = isObject(cfg?.plans) ? cfg.plans : {};
  return { mode: MODES.includes(plans.checkpoint) ? plans.checkpoint : STANDARD.mode };
}

/**
 * Should the work be staged?
 * @param {{ mode: string, entry?: object|null, zones?: string[], smallest?: boolean }} o mode: plans.checkpoint; entry:
 *   the plan entry the work belongs to; zones: the accepted zone ids it meets; smallest: the PG-2 answer was "smallest
 *   version first"
 * @returns {{ offer: boolean, ask: boolean, mode: string, why: string|null, text: string, choices: object[] }}
 */
function stagingOffer({ mode = STANDARD.mode, entry = null, zones = [], smallest = false } = {}) {
  const none = (text) => ({ offer: false, ask: false, mode, why: null, text, choices: [] });
  if (mode === 'off') return none('No staging (plans.checkpoint off): add as asked.');
  if (smallest)
    return {
      offer: true,
      ask: false,
      mode,
      why: 'the smallest version first was chosen',
      text: 'Stage it: the smallest version first was chosen, so stage 1 now and the rest waits on one checkpoint question.',
      choices: [],
    };
  const why = entry ? G.needWhy(entry, zones) : null;
  if (!why) return none('No staging: the plan is not large (size L or XL) and meets no sensitive zone. Add as asked.');
  if (mode === 'always')
    return {
      offer: true,
      ask: false,
      mode,
      why,
      text: `Stage it (plans.checkpoint always): ${entry.id} is ${why}.`,
      choices: [],
    };
  return {
    offer: true,
    ask: true,
    mode,
    why,
    text: `${entry.id} is ${why}. Stage it?`,
    choices: [
      {
        key: 'stage',
        label:
          'Stage it (recommended): stage 1 now (1-2 tasks, a thin slice), the rest waits on one checkpoint question ' +
          'that opens when stage 1 is done',
        recommended: true,
      },
      { key: 'all', label: 'Queue it all startable', recommended: false },
    ],
  };
}

/** The checkpoint id: CP-<plan>, or CP-<first stage task> without a plan. */
function checkpointId({ plan = null, stage = [] } = {}) {
  const base = typeof plan === 'string' && plan.trim() ? plan.trim() : (stage ?? [])[0];
  return typeof base === 'string' && base ? `${PREFIX}${base}` : null;
}

/**
 * The question to register with the add (`{ tasks, question: { [id]: question } }`); the rest of the tasks get the id
 * in `waiting_on`.
 * @param {{ plan?: string|null, stage: string[], success?: string|null }} o stage: the stage-1 task ids; success: the
 *   success measure (from the decision section or the request), one line
 * @returns {{ id: string|null, question: object|null, error: string[] }}
 */
function checkpointQuestion({ plan = null, stage = [], success = null } = {}) {
  const list = Array.isArray(stage) ? stage.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()) : [];
  const error = [];
  if (!list.length) error.push('a checkpoint needs the stage-1 task ids (--stage <id,id>)');
  const id = checkpointId({ plan, stage: list });
  if (id && id.length > ID_MAX) error.push(`the checkpoint id ${id} is over ${ID_MAX} characters; use a shorter plan id`);
  if (error.length) return { id: null, question: null, error };
  const measure = typeof success === 'string' && success.trim() ? success.trim().replace(/[.\s]+$/, '') : null;
  return {
    id,
    question: {
      type: 'condition',
      text: `The first part is done. Success measure: ${measure ?? "the first part's acceptance criteria"}. Continue, adjust or stop?`,
      recommendation: 'Continue',
      choices: [...CHOICES],
      context:
        `The first part (${list.join(', ')}) is merged. Continue starts the rest with your answer in their missions. Adjust ` +
        'parks them so their missions can be rewritten (then ravenseat continue <id>). Stop parks them; cancel them ' +
        'yourself (ravenseat set <id> cancelled).',
      after: list,
    },
    error: [],
  };
}

/** The prefix of a plan tolerance question id (lib/planTolerance.js). */
const TOL_PREFIX = 'TOL-';

/**
 * The plan tolerance question (TOL-1): the same shape as the checkpoint, with the full owner card, since it is a choice.
 * @param {{ id: string, plan: string, used: number, tracks: number, why: string, raise: string, recommend: 'continue'|'cut',
 *   held?: string[], open?: number }} o used: tasks plus fix rounds; tracks: the size in tracks it is measured against;
 *   why: what passed the tolerance, one line; raise: the label of the size Continue raises to ("L", "30 tracks");
 *   recommend: the recommended choice; open: the plan's open tasks
 * @returns {{ id: string, question: object }}
 */
function toleranceQuestion({ id, plan, used, tracks, why, raise, recommend = 'cut', open = 0 }) {
  const choices = [`Continue (raise to ${raise})`, 'Cut scope', 'Stop'];
  const recommendation = recommend === 'continue' ? choices[0] : choices[1];
  return {
    id,
    question: {
      type: 'question',
      text: `Plan ${plan} has used ${used} of ${tracks} tracks. Continue (raise size), cut scope, or stop?`,
      recommendation,
      choices,
      category: 'product',
      context:
        `${why}. New tasks of ${plan} wait on this answer; running tasks finish. ` +
        (recommend === 'continue'
          ? `Continue is recommended because only ${open} task${open === 1 ? ' is' : 's are'} open, so the plan is close to done.`
          : `Cut scope is recommended because ${open} tasks are still open: keep what meets the success measure, park the rest.`),
      if_yes:
        recommend === 'continue'
          ? `The held tasks start with the next fill, and the plan is measured against ${raise} from now on.`
          : 'The held tasks are parked; rewrite or cancel the ones outside the trimmed scope, then ravenseat continue <id>.',
      if_no:
        recommend === 'continue'
          ? 'Cut scope parks the held tasks for a rewrite; Stop parks them and you cancel them.'
          : `Continue lets the held tasks start and measures the plan against ${raise}; Stop parks them and you cancel them.`,
    },
  };
}

/**
 * The owner's answer to a checkpoint (or a plan tolerance question), under the same lock as the resolve and after it.
 * Mutates the queue.
 * @returns {null | { sp: string, action: 'continue'|'adjust'|'stop'|'none', ids: string[], error: string|null }} null =
 *   not a checkpoint question. A tolerance answer "Cut scope" is action adjust.
 */
function ownerChoice(queue, sp, answer, { by = null, now = new Date().toISOString() } = {}) {
  const q = queue?.question?.[sp];
  if (typeof sp !== 'string') return null;
  const tolerance = sp.startsWith(TOL_PREFIX) && q != null && typeof q === 'object';
  if (!tolerance && (!sp.startsWith(PREFIX) || !Array.isArray(q?.after))) return null;
  const s = String(answer ?? '').trim().toLowerCase();
  const ids = (queue.tasks ?? [])
    .filter((o) => o.status === 'waiting' && (o.waiting_on ?? []).includes(sp))
    .map((o) => o.id);
  const adjust = s.startsWith('adjust') || (tolerance && s.startsWith('cut'));
  const action = s.startsWith('continue') ? 'continue' : adjust ? 'adjust' : s.startsWith('stop') ? 'stop' : 'none';
  if (action === 'continue' || action === 'none' || !ids.length) return { sp, action, ids, error: null };
  const L = require('./queueLogic.js');
  const what = tolerance ? 'plan tolerance question' : 'checkpoint';
  const reason =
    action === 'adjust'
      ? `rewrite the mission after ${what} ${sp}, then ravenseat continue <id>`
      : `the owner chose stop at ${what} ${sp}: cancel (ravenseat set <id> cancelled) or ravenseat continue <id>`;
  const p = L.park(queue, ids, { by: by ?? 'owner', reason, now });
  return { sp, action, ids, error: p.error?.length ? p.error.join('; ') : null };
}

module.exports = {
  MODES,
  STANDARD,
  CHOICES,
  PREFIX,
  TOL_PREFIX,
  checkpointSetup,
  toleranceQuestion,
  stagingOffer,
  checkpointId,
  checkpointQuestion,
  ownerChoice,
};
