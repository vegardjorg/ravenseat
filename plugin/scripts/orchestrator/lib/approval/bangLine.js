// =============================================================
// approval/bangLine.js: PHONE-PATH-1, a leading "!" owner message is the owner's own command line. Pure.
// Split out of lib/approvalAsk.js (SPLIT-APPROVAL-1), which re-exports the public names; no behaviour change.
// =============================================================
'use strict';

const NAMES = require('../productNames.js');

// ---- PHONE-PATH-1: a leading "!" owner message is the owner's own command line --------------------------------------

/**
 * PHONE-PATH-1: the queue command a "!" owner message names ("!ravenseat resolve Q-1 --choice 1", typed on the phone,
 * where it arrives as text), without the "!", or null: the message's first character is "!" and its first word after
 * it is the queue CLI's name (productNames isCliName). Only the first line counts. Pure; never throws.
 */
function bangLine(text) {
  try {
    const first = String(text ?? '').replace(/^\s+/, '').split(/\r?\n/)[0];
    if (!first.startsWith('!')) return null;
    const command = first.slice(1).trim();
    const word = command.split(/\s/)[0];
    return word && NAMES.isCliName(word) ? command : null;
  } catch {
    return null; // error-ignored: no bang line; the message is read as any other
  }
}

/** PHONE-PATH-1: the context line hook-context.mjs adds for a "!" owner message (bangLine). */
const BANG_LINE_NOTE =
  'The owner\'s message starts with "!": it is the owner\'s own command line, typed in chat. Run the command it names ' +
  'as written, from the main session; where the command needs the owner add --by owner, and add --owner-said with the ' +
  "owner's whole message word for word. The owner line guard passes it; no board or terminal step is needed.";

module.exports = {
  bangLine,
  BANG_LINE_NOTE,
};
