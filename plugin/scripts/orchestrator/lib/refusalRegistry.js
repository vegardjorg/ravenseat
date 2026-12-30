'use strict';
// =============================================================
// refusalRegistry.js: every deny the main session's owner-message guards can give (LOCK-GUARD-1, owner 17.12).
//
// Why: owner messages held queue work for a tick, a dotted id could not be answered from the phone, and --owner-said
// refusals cost turns. Owner calibration: "Its not a bank, its git, rollback a click away." A deny aimed at the owner's
// messages (owner lines, owner-first, stop words) is kept only for the irreversible (a real push to the remote); the
// rest is a note or at most one dialog. Denies that keep a dialog away from the owner (a command shape, a popup, a
// permission mode no one watches) stay denies: they are the goal, not a lock (orchestrator scope note 17.12).
//
// Scope: the sources in SOURCES. Each deny site there carries a marker comment `refusal: <key>` on its line (or up to
// two lines above), and a site that only sends a decided reason on carries `refusal-emit: <what>`.
// tests/guards/refusalRegistry.test.mjs scans the sources and fails when a deny site has no marker, a marker names a key
// that is not listed here, an entry has no file or written why, or an owner-aimed entry is not irreversible.
// =============================================================

/** The sources scanned for deny sites (repo-relative), besides the approval folder below. */
const FIXED_SOURCES = Object.freeze([
  'plugin/scripts/orchestrator/hook-owner-first.mjs',
  'plugin/scripts/orchestrator/hook-prompt-shape.mjs',
  'plugin/scripts/orchestrator/lib/approvalAsk.js',
]);
/** SPLIT-APPROVAL-1: approvalAsk.js only re-exports; its code (and every deny site) lives in this folder, all scanned. */
const APPROVAL_DIR = 'plugin/scripts/orchestrator/lib/approval';

let sources = null;
/**
 * The sources: the fixed ones and every .js file in lib/approval/, read from the folder so a new module is scanned
 * without a list to keep (read on first use only: the hook that loads this file never asks). Throws when the folder
 * cannot be read: the scan fails rather than pass on fewer sources.
 */
function sourcesOf() {
  if (!sources) {
    const files = require('node:fs')
      .readdirSync(require('node:path').join(__dirname, 'approval'))
      .filter((f) => f.endsWith('.js'))
      .sort()
      .map((f) => `${APPROVAL_DIR}/${f}`);
    sources = Object.freeze([...FIXED_SOURCES, ...files]);
  }
  return sources;
}

/**
 * The deny reasons. key: the marker word; file: where it is given; why: the reason it may refuse; aim: 'owner' for a
 * deny that waits on the owner's messages (owner lines, owner-first, stop words), 'dialog' for one that keeps a dialog
 * away from the owner; irreversible: true when it guards a step that cannot be rolled back with git. An owner-aimed
 * deny must be irreversible.
 */
const REFUSALS = Object.freeze([
  {
    key: 'owner-first-push',
    file: 'plugin/scripts/orchestrator/hook-owner-first.mjs',
    why: 'a push to the remote while an owner message waits: a push cannot be taken back with a click, so it waits for the answer',
    aim: 'owner',
    irreversible: true,
  },
  {
    key: 'owner-line-old',
    file: 'plugin/scripts/orchestrator/lib/approval/findings.js',
    why: "a --by owner call whose newest owner chat line is over 30 minutes old: an old line never approves a later step; the reason says to ask the owner in chat",
    aim: 'owner',
    irreversible: false,
    ownerDecision: 'owner 17.12 freshness rule ("LOCK-GUARD-1, as recommend"): a line over 30 minutes old is a real deny [om-d3985193d0a2]',
  },
  {
    key: 'owner-popup',
    file: 'plugin/scripts/orchestrator/hook-owner-first.mjs',
    why: 'AskUserQuestion with ownerQuestions.popup off: the reason says to ask in chat instead, in the same turn',
    aim: 'dialog',
    irreversible: false,
  },
  {
    key: 'owner-popup-away',
    file: 'plugin/scripts/orchestrator/hook-owner-first.mjs',
    why: 'AskUserQuestion while the owner is away: no one sees it; the reason says to register the question and go on',
    aim: 'dialog',
    irreversible: false,
  },
  {
    key: 'dialog-shape',
    file: 'plugin/scripts/orchestrator/hook-prompt-shape.mjs',
    why: 'a command shape that opens a permission dialog: the reason names the shape to use instead (guards.promptShape off turns it off)',
    aim: 'dialog',
    irreversible: false,
  },
  {
    key: 'permission-mode',
    file: 'plugin/scripts/orchestrator/lib/approval/awayBridge.js',
    why: 'an approval ask in dontAsk or bypassPermissions, where no one sees the dialog: the reason says how the owner runs it',
    aim: 'dialog',
    irreversible: false,
  },
  {
    key: 'away-queued',
    file: 'plugin/scripts/orchestrator/lib/approval/awayBridge.js',
    why: 'an approval ask while the owner is away: queued for the owner as ask-<n>; the reason says to go on with other work',
    aim: 'dialog',
    irreversible: false,
  },
  {
    key: 'owner-line-one-pass',
    file: 'plugin/scripts/orchestrator/lib/approval/ownerCall.js',
    why: 'an owner call whose owner line already gave its one pass and would keep a dialog: the reason names one batched decide --apply-recommended for every answer of the line, or a new owner line',
    aim: 'dialog',
    irreversible: false,
  },
  {
    key: 'owner-flag-line',
    file: 'plugin/scripts/orchestrator/lib/approval/ownerCall.js',
    why: 'a merge --allow-guard / --allow-unreviewed (and --allow-secret when merge.deliver is pull-request, whatever the permission groups say) with no owner line to pass on (no --owner-said, a quote that is none of the owner lines, or a line that does not name the task) would keep a dialog: the reason gives the question to ask the owner in chat (a plain yes to it is enough) and says to run the merge once with --owner-said',
    aim: 'dialog',
    irreversible: false,
  },
  {
    key: 'time-budget',
    file: 'plugin/scripts/orchestrator/lib/approval/findings.js',
    why: 'the push guard ran out of time on a line that is not critical-shaped: nothing ran, the reason says to run it again',
    aim: 'dialog',
    irreversible: false,
  },
]);

/**
 * The owner locks LOCK-GUARD-1 removed (owner 17.12): no source may give them as a deny again. A hold on an owner step,
 * a stop word hold, the --owner-said refusal, a spent, stale, unnamed or missing owner line deny, and the OWNER-ACK
 * strict deny-once (now a note).
 */
const REMOVED = Object.freeze([
  'owner-first-step',
  'owner-first-stop-word',
  'owner-said-missing',
  'owner-line-spent',
  'owner-line-stale',
  'owner-line-none',
  'owner-line-reading',
  'owner-ack-strict',
]);

/** An owner mark (`om-<hex>`): the owner's word as a mission carries it (LOCK-GUARD-1 r4). */
const OWNER_MARK = /\bom-[0-9a-f]{8,}\b/;

/** The registry entry for a key, or null. */
function refusalOf(key) {
  return REFUSALS.find((r) => r.key === key) ?? null;
}

/**
 * True when an entry may be a deny: a dialog-avoiding deny, an owner-aimed one that guards the irreversible, or an
 * owner-aimed one the owner approved in writing (ownerDecision: when and what, e.g. the 17.12 freshness rule, with the
 * owner mark of the mission that carried the answer, `om-<hex>`: free text alone is no approval, LOCK-GUARD-1 r4).
 */
function mayDeny(entry) {
  if (!entry || typeof entry.file !== 'string' || !entry.file || typeof entry.why !== 'string' || !entry.why.trim()) return false;
  if (entry.aim === 'dialog') return true;
  if (entry.aim !== 'owner') return false;
  return entry.irreversible === true || (typeof entry.ownerDecision === 'string' && OWNER_MARK.test(entry.ownerDecision));
}

module.exports = {
  get SOURCES() {
    return sourcesOf();
  },
  REFUSALS,
  REMOVED,
  refusalOf,
  mayDeny,
};
