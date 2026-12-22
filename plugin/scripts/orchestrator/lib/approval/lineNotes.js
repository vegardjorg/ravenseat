// =============================================================
// approval/lineNotes.js: LOCK-GUARD-1, the owner line notes of this process (one hook process per tool call): the
// push guard adds them, hook-owner-first.mjs takes them after the decision. The only state here is that list.
// Split out of lib/approvalAsk.js (SPLIT-APPROVAL-1), which re-exports the public names; no behaviour change.
// =============================================================
'use strict';

const NAMES = require('../productNames.js');
const { ownerLineKey } = require('./ownerSaid.js');
const { callIds } = require('./ownerLine.js');

// ---- LOCK-GUARD-1 (owner 17.12): owner line notes instead of refusals ------------------------------------------------

/** The owner line notes of this process (one hook process per tool call): the push guard sends them as context. */
const OWNER_LINE_NOTES = [];

/** Adds one owner line note (deduped). */
function ownerLineNote(text) {
  if (text && !OWNER_LINE_NOTES.includes(text)) OWNER_LINE_NOTES.push(text);
}

/** The owner line notes so far, emptied (hook-owner-first.mjs ownerFirstNote reads them after the decision). */
function takeOwnerLineNotes() {
  return OWNER_LINE_NOTES.splice(0);
}

/** A call as shown in a note: the CLI word, the command and its first ids. */
function callShown(call) {
  const ids = callIds(call).ids.map((id) => id.toUpperCase());
  return `\`${[NAMES.CLI_NAME, call.name, ...ids.slice(0, 3)].join(' ')}\``;
}

/** The first 80 characters of an owner line, whitespace folded, secret-looking values redacted. */
function lineExcerpt(text) {
  let flat = ownerLineKey(text);
  try {
    flat = require('../askBundle.js').redact(flat).text;
  } catch {
    flat = '[line not shown]'; // error-ignored: no raw text when the redaction fails
  }
  return flat.length > 80 ? `${flat.slice(0, 80)}...` : flat;
}

module.exports = {
  ownerLineNote,
  takeOwnerLineNotes,
  callShown,
  lineExcerpt,
};
