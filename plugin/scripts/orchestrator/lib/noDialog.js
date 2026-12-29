// =============================================================
// noDialog.js: NO-DIALOG-1 (owner 17.12: a permission dialog on the owner's phone stops the whole session until it is
// clicked; "if a problem is legitimate, send a message and wait for the answer"). The hooks pass every permission
// decision through held() right before they write it: with approvals.dialog off (the default) an "ask" becomes a deny
// with one plain line that names what was held and the owner question the orchestrator puts in the chat. approvals.dialog
// on gives the ask back unchanged (Claude Code's dialog, as before). A deny or an allow is never changed, so nothing that
// was a deny becomes an allow, and the hard floor (force push, branch delete, mirror, secrets) stays a deny.
// Pure: no file, no process. Tests: tests/orchestrator/lib/__tests__/noDialog.test.ts.
// =============================================================
'use strict';

/** The longest piece of the old reason the one line keeps (the held step and its detail). */
const HELD_MAX = 900;

/**
 * The dialog's own tail (lib/approvalAsk.js TAIL, lib/pushBatch.js ownerQuestion): "Say yes only if ... (setting)." It
 * speaks to the person who clicks, so the chat line leaves it out.
 */
const DIALOG_TAIL = /\s*Say yes only if [^(]*\([^)]*\)\.?/g;

/**
 * The test suite's switch (vitest.config.mjs test.env): the many spawn tests written for the ask path keep reading it,
 * while tests/orchestrator/lib/__tests__/noDialog.test.ts checks the default with an empty env. It can only bring the
 * old dialog back, never pass a step, and a hook reads it from the environment Claude Code was started with, which a
 * command prefix in a tool call does not reach.
 */
const TEST_ENV = 'CQ_TEST_DIALOG';

/**
 * True when approvals.dialog is on ('on' or true), or TEST_ENV is 'on' in `env`. `cfg` is the config or a reader of
 * it; a missing key, any other value, or a reader that throws reads as off (the default): an unreadable setting never
 * brings a dialog back.
 */
function dialogOn(cfg, env = process.env) {
  if (env?.[TEST_ENV] === 'on') return true;
  try {
    const k = typeof cfg === 'function' ? cfg() : cfg;
    const v = k?.approvals?.dialog;
    return v === 'on' || v === true;
  } catch {
    return false; // error-ignored: the default (off)
  }
}

/**
 * The old reason on one line (every line break and run of spaces one space), without the dialog's tail, cut to HELD_MAX
 * characters. It keeps the detail the orchestrator needs to ask well (what is missing, the commit count, the way out).
 */
function heldStep(reason) {
  const flat = String(reason ?? '').replace(DIALOG_TAIL, '').replace(/\s+/g, ' ').trim();
  if (!flat) return 'a step that needs the owner.';
  const cut = flat.length > HELD_MAX ? `${flat.slice(0, HELD_MAX - 3).trimEnd()}...` : flat;
  return /[.?!]$/.test(cut) ? cut : `${cut}.`;
}

const OWNER_SAID = 'record the answer with --owner-said "<their line>" on the same call';

/** The push family of guard rules (a push, a tag push, another branch's push). */
const PUSH_FAMILY = /push|tag|branch/;

/**
 * PUSH-WORD-ONLY-1 (owner 17.12: "Dont recommend push"): the push family's held line asks nothing. A push waits for the
 * owner's own word; a question about it would be a push suggestion in chat.
 * TAG-YES-1 (owner 26.12): except one short question when the owner clearly meant a push and only the word is missing;
 * their yes to it counts (lib/pushBatch.js pushYesCheck, which reads this very form). Said only for a push whose yes can
 * count (`push.ask`): with push.chatWord off, or for another branch or --tags, the owner would say yes and be refused again.
 */
const PUSH_ASK =
  'Only when the owner clearly meant a push and just the word is missing, ask one short question that names what goes out, ' +
  'like this: "Did you mean push of <main, the branch or the tag> at <commit>", alone in its message. A plain yes right ' +
  'after it counts for that push, once, alone on its line with no options. Never suggest a push otherwise; go on with other work.';
const PUSH_WORD = 'A push waits for the owner\'s own word "push"';
const pushHeld = (push) => (push?.ask === true ? `${PUSH_WORD}. ${PUSH_ASK}` : `${PUSH_WORD}; do not ask about it, go on with other work.`);

/**
 * PUSH-WORD-HOLD-1: the owner's push word was accepted and another question holds the push. The held line never says to
 * wait for the word then: the owner has given it, and would only have to write it again.
 */
const PUSH_ACCEPTED =
  'The owner\'s word "push" counts; what holds this push is the question above, not the word. Fix it, or tell the owner in the chat what holds it.';

/** Push-check's verdict holds the push, and the owner's word does not open it (push.mode threshold and per-merge). */
const PUSH_VERDICT = 'Fix what push-check names, or tell the owner in the chat what holds it.';

/** PUSH_ACCEPTED when the owner's override word can open the push. Only here: they have asked for this push already. */
const pushOverride = (word) =>
  `The owner's word "push" counts; the question above holds it. Fix it, or tell the owner: the answer "${word}" lets this call through once.`;

/** The end of a held push line: the way on when there is one, else what holds it. `push` and `word`: see held. */
function pushTail(push, word) {
  const way = typeof push?.way === 'string' && push.way ? push.way : null;
  if (push?.verdict) return way ? `${PUSH_VERDICT} ${way}` : PUSH_VERDICT;
  if (push?.waitsForWord) return way ? `${pushHeld(push)} ${way}` : pushHeld(push);
  return way ?? (push?.accepted ? (word ? pushOverride(word) : PUSH_ACCEPTED) : pushHeld(push));
}

/**
 * RELEASE-YES-1: how to ask for the one GitHub write a chat yes lets through (lib/pushBatch.js releaseYesCheck reads this very
 * form). Said only when a yes is all that is missing (`push.release`).
 */
const RELEASE_ASK =
  'Ask the owner in chat with one short question that names the release and nothing else, like this: "Shall I publish the ' +
  'release <tag>", alone in its message or last in it on a line of its own. Show the title and notes above it, and end them with a full sentence. Wait for the answer: a plain yes right after it ' +
  'counts once, within 30 minutes. Then run this same line again, alone.';

/** The owner question for the chat and how its answer is recorded, by the guard's rule (null for the push family). */
function questionFor(rule) {
  const r = String(rule ?? '');
  if (r === 'time-budget')
    return 'the guard could not finish checking this line in time, run it again?; record the answer with the same line run again after their yes';
  if (/unread/.test(r))
    return 'may I run this line the guard cannot read, or rewrite it?; record the answer with the line rewritten in a plain form (one command per call), or the owner runs it in their own terminal';
  if (r === 'deploy') return 'deploy this now?; record the answer with the same deploy run again after their yes, or the owner runs it in their own terminal';
  if (/^gh-|github/.test(r))
    return 'may I post this to GitHub?; record the answer with the owner running the command in their own terminal (on a chat line only the release of a tag that is on the remote can go out, never another GitHub write)';
  if (PUSH_FAMILY.test(r)) return null; // PUSH-WORD-ONLY-1: never a push question (held writes pushTail)
  // HELD-TEXT-RECORD-1: no guard reads --owner-said for these two, so the same call is held again after the owner's yes.
  if (/record-write/.test(r))
    return 'will you write this file yourself?; a yes in the chat does not open it, so the owner makes the write in their own terminal. A line that ' +
      'is not meant to write the owner records needs no question: rewrite it in a plain form (the text in a file, one command per call)';
  if (/control-file/.test(r))
    return 'may I write this file?; a yes in the chat does not open it, so show the owner the exact change and they make it in an editor or in their own terminal';
  return `may I run this held step?; ${OWNER_SAID}, or the owner runs it in their own terminal`;
}

/** questionFor when the owner's override word opens the step (lib/ownerOverride.js): the short question, and another way on. */
function askWithWord(rule, word) {
  const r = String(rule ?? '');
  const plain = 'rewrite it in a plain form (one command per call)';
  const [question, other] = /unread/.test(r)
    ? ['may I run this line the guard cannot read', `Or ${plain}.`]
    : r === 'deploy'
      ? ['deploy this now', '']
      : /^gh-|github/.test(r)
        ? ['may I make this change on GitHub', '']
        : /record-write/.test(r)
          ? ['may I write this file', `A line not meant to write the owner records: ${plain}.`]
          : /control-file/.test(r)
            ? ['may I write this file', '']
            : ['may I run this held step', 'A yes on the same call with --owner-said "<their line>" counts too.'];
  return `Ask the owner in chat: ${question}? Show the exact step and wait. If they answer "${word}", run this same call again: it goes through once.${other ? ` ${other}` : ''}`;
}

/**
 * The decision a hook writes, and its reason: { decision, reason }. An "ask" with approvals.dialog off becomes a deny
 * with one line: what was held, the owner question for the chat, and how the answer is recorded. Everything else, and
 * an ask with approvals.dialog on, is returned unchanged.
 * @param {string|undefined} decision 'allow' | 'deny' | 'ask' | ...
 * @param {string|undefined} reason
 * @param {{ cfg?: object|(() => object), rule?: string, env?: object, word?: string|null,
 *   push?: { accepted?: boolean, verdict?: boolean, waitsForWord?: boolean, way?: string|null, ask?: boolean, release?: boolean } }} [o] env: process.env by
 *   default. push.ask (TAG-YES-1) = a yes to one question can let this push through; push.release (RELEASE-YES-1) = the
 *   same for this GitHub release. push
 *   (PUSH-WORD-HOLD-1, the push family only): accepted = the owner's push word counts; verdict = push-check holds it and no word opens it; waitsForWord = it does not and the
 *   model cannot settle that; way = the way on (lib/pushBatch.js pushReadingWay), kept whole after the cut reason.
 *   word: the owner's override word when it can open this step (lib/ownerOverride.js judge); without it the line never names one.
 */
function held(decision, reason, { cfg, rule, env = process.env, push = null, word = null } = {}) {
  if (decision !== 'ask' || dialogOn(cfg, env)) return { decision, reason };
  const label = rule ? `Held (${rule})` : 'Held';
  // The no-dialog deny (approvals.dialog off): it keeps a dialog away from the owner, never a new refusal of a step.
  const question = questionFor(rule);
  if (question === null) return { decision: 'deny', reason: `${label}: ${heldStep(reason).replace(/\?/g, '.')} ${pushTail(push, word)}` };
  if (rule === 'gh-write' && push?.release === true) return { decision: 'deny', reason: `${label}: ${heldStep(reason)} ${RELEASE_ASK}` };
  if (word && rule !== 'time-budget') return { decision: 'deny', reason: `${label}: ${heldStep(reason)} ${askWithWord(rule, word)}` };
  return {
    decision: 'deny',
    reason:
      `${label}: ${heldStep(reason)} Ask the owner in chat: ${question}. Wait for the answer and never retry it ` +
      'in a way that raises a dialog (approvals.dialog off).',
  };
}

module.exports = { PUSH_ASK, dialogOn, held, heldStep, questionFor, HELD_MAX, TEST_ENV };
