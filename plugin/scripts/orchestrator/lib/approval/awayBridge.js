// =============================================================
// approval/awayBridge.js: what a finding becomes in the session's permission mode (forMode), and the away
// bridge's deny with the redacted reason (awayDeny). Pure except the lazy askBundle and awayMode reads.
// Split out of lib/approvalAsk.js (SPLIT-APPROVAL-1), which re-exports the public names; no behaviour change.
// =============================================================
'use strict';

const { DENY_MODES } = require('./setup.js');

/**
 * PHONE-PATH-1 (owner 17.12): the chat path an owner-gated call has (findingOf adds it when every asking call is a
 * chatCall), named before the board and the terminal. forMode and awayDeny look for its start (CHAT_PATH_MARK).
 */
const CHAT_PATH_MARK = 'Chat path:';
const CHAT_PATH_NOTE =
  `${CHAT_PATH_MARK} the owner's next chat line, quoted word for word in ${'--owner-said'} on this same call (plus ` +
  `--reading "<how you read it>" when the line names no id), passes it from the main session, with no board or ` +
  'terminal step.';

/**
 * PHONE-PATH-1: true when a finding is an owner call's ask whose reason names the chat path (CHAT_PATH_NOTE). A finding
 * of another rule (a push the same line holds, for one) never counts, whatever its reason quotes.
 */
// PREPUSH-CLEAN-1 (3): decide --apply-recommended without --by owner is override-owner-command and has the path too.
const CHAT_PATH_RULES = new Set(['override-by-owner', 'override-owner-command']);
const hasChatPath = (finding) => CHAT_PATH_RULES.has(finding?.rule) && String(finding?.reason ?? '').includes(CHAT_PATH_MARK);

/** An approval ask for this permission mode: "deny" with the way out in DENY_MODES; away mode denies every ask. */
function forMode(finding, mode, { away = null } = {}) {
  if (away && finding?.decision === 'ask') return awayDeny(finding, away);
  if (!finding || finding.decision !== 'ask' || !finding.approval) return finding;
  if (!DENY_MODES.includes(String(mode))) return finding;
  // PHONE-PATH-1: an owner-gated call with the chat path names it first; the board and the terminal are alternatives.
  if (hasChatPath(finding))
    return {
      ...finding,
      decision: 'deny', // refusal: permission-mode
      reason:
        `${finding.reason} This session runs in permission mode ${mode}, where no one sees the question, so it is ` +
        "denied instead. Ask the owner in chat: their answer, quoted in --owner-said on the same call, applies it (the chat " +
        'path above). They can also run it in their own terminal or on the board.',
    };
  // PERM-6: a Permission prompts switch also has the board (it runs the CLI outside Claude Code).
  const wayOut = finding.rule === 'permission-grant' ? 'run it in your own terminal or on the board.' : 'run the command yourself in your own terminal.';
  return {
    ...finding,
    decision: 'deny', // refusal: permission-mode
    reason:
      `${finding.reason} This session runs in permission mode ${mode}, where no one sees the question, so it is ` +
      `denied instead. If you want it, ${wayOut}`,
  };
}

/**
 * Away mode (AUTO-2): every main-session ask becomes a final deny saying the line is queued; the reason is redacted
 * (awayReason). away: { id: the queued ask, answers: the line answers asks itself, secret: never stored }.
 */
function awayDeny(finding, away) {
  const unread = /-unread$|^unread-/.test(String(finding.rule ?? ''));
  const chat = !unread && hasChatPath(finding);
  const queued = away.answers
    ? 'The owner is away (approvals.mode, ravenseat away), and this line applies or answers queued asks, which only the owner does: it is not queued again.'
    : away.secret
      ? "The owner is away (approvals.mode, ravenseat away), and this line holds the board's key or one of the project's secret values, so it is not queued (the queue and the board would show it). Name the step, never the value, in your summary for the owner."
      : away.id && chat
        ? `Queued for the owner as ${away.id} (away mode). The chat path comes first: when the owner answers in chat, run ` +
          'the same call again with their line in --owner-said (plus --reading when it names no id) and it applies from ' +
          'the main session; /ravenseat:decide, the board and ravenseat away apply --by owner work too.'
        : away.id
          ? `Queued for the owner as ${away.id} (away mode): they answer it on the board or from ravenseat decide (in Claude Code: /ravenseat:decide), and ravenseat away apply --by owner runs it.`
          : 'The owner is away (approvals.mode, ravenseat away); the line could not be queued, so name it in your summary for the owner.';
  const next = unread
    ? ' Go on with other work. If you still need it, rewrite it readable (Write/Edit for notes, one command per call); never retry this line another way.'
    : chat
      ? " Go on with other work; never retry this line without the owner's new chat line."
      : ' Go on with other work; never retry this line another way.';
  // refusal: away-queued
  return { ...finding, decision: 'deny', away: away.id ?? null, reason: `${awayReason(finding)} ${queued}${next}` };
}

/**
 * The board's key in a text: an X-Queue-Key header value or the key link. A replace pattern with groups, so it is its
 * own copy of lib/awayMode.js BOARD_KEY (a test pattern); awayReason checks its result with awayMode's holdsSecret,
 * so when the two drift a missed key form gives the rule-only text, never the key (AUTO-2b-RV1).
 */
const BOARD_KEY_VALUE = /(x-queue-key\s*:?\s*["']?)[^\s"']+|([#&?]key=)[A-Za-z0-9_-]{16,}/gi;
/** A header this file already redacted: awayMode's BOARD_KEY matches the header name alone, so it is masked for the check. */
const REDACTED_HEADER = /x-queue-key(\s*:?\s*["']?\[REDACTED:board-key\])/gi;

/**
 * The away deny's reason with secrets and the board key redacted (AUTO-2b). An error, or a redacted text that
 * lib/awayMode.js holdsSecret still flags, gives the rule name only. The .env values come from lib/secretLiterals.js,
 * which fails open: when they cannot be read, only the patterns (askBundle redact) and the board key run.
 */
function awayReason(finding) {
  const ruleOnly = () => `A guard stopped this line (rule ${String(finding?.rule ?? 'unknown')}); its reason is left out here.`;
  try {
    const redacted = require('../askBundle.js').redact(String(finding?.reason ?? '')).text;
    const text = redacted.replace(BOARD_KEY_VALUE, (_, h, k) => `${h ?? k}[REDACTED:board-key]`);
    // Lazy require: lib/awayMode.js requires this file too, so neither loads the other at module load.
    if (require('../awayMode.js').holdsSecret(text.replace(REDACTED_HEADER, 'header$1'))) return ruleOnly();
    return text;
  } catch {
    return ruleOnly();
  }
}

module.exports = {
  CHAT_PATH_NOTE,
  forMode,
  awayDeny,
};
