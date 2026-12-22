// =============================================================
// approval/assent.js: OWNER-YES-1, the approvals.assent row: a loose assent ("yes", "approve both") and the
// question part it answers. Pure.
// Split out of lib/approvalAsk.js (SPLIT-APPROVAL-1), which re-exports the public names; no behaviour change.
// =============================================================
'use strict';

const { ownerLineKey } = require('./ownerSaid.js');
const { idWords, callIds, lineTokens, lineNamesCall, BARE_ASSENTS, askedIds, ownWords } = require('./ownerLine.js');

// ---- OWNER-YES-1 (owner 17.12): the hidden row approvals.assent, loose (the setting's default) or rigid ----------------

/**
 * OWNER-YES-1: the assent mode of a value or a reader. 'loose' only for the exact word loose; anything else (a missing
 * option, an unknown word, a reader that throws) is 'rigid', today's HF-FLOW-C (fail closed). The push guard passes
 * approvals.assent with 'loose' for a missing key, so the setting's default is loose.
 */
function assentMode(value) {
  try {
    const v = typeof value === 'function' ? value() : value;
    return String(v ?? '').trim().toLowerCase() === 'loose' ? 'loose' : 'rigid';
  } catch {
    return 'rigid'; // error-ignored: the narrow mode stands
  }
}

/** OWNER-YES-1: how long an owner line stays usable for the ids it covered while newer owner messages come in. */
const ASSENT_KEEP_MS = 30 * 60 * 1000;

/** OWNER-YES-1: the words of a text, lower case, letters of any script (æøå) and ids kept whole. */
const wordsOf = (text) =>
  String(text ?? '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}_.-]+/u)
    .flatMap(idWords);

// LANG-WORDS-1 (owner 17.12): the loose assent lists below are English only; other languages take the --reading path.
/** OWNER-YES-1: the assent heads (word sequences, longest first) a loose assent line starts with. */
const ASSENT_HEADS = [
  ['as', 'recommended'], ['as', 'recommend'], ['go', 'ahead'], ['do', 'it'], ['yes'], ['yep'], ['yeah'], ['ok'], ['okay'],
  ['sure'], ['agreed'], ['approve'], ['approved'], ['go'],
];
/** OWNER-YES-1: an assent head that is a command word: the line then covers only that command. */
const HEAD_VERBS = { approve: 'approve', approved: 'approve' };
/** OWNER-YES-1: filler after the head ("to both", "on all", "on 2 questions", "please"). */
const ASSENT_FILLER = new Set([
  'to', 'on', 'for', 'of', 'the', 'them', 'and', 'all', 'please', 'question', 'questions', 'point', 'points', 'item', 'items',
]);
/** OWNER-YES-1: count words ("both" is two). */
const ASSENT_COUNTS = { both: 2, two: 2, three: 3, four: 4, five: 5 };
/** LANG-WORDS-1: the assent word lists, read-only copies for the tests. */
const ASSENT_WORDS = Object.freeze({
  bare: [...BARE_ASSENTS],
  heads: ASSENT_HEADS.map((h) => [...h]),
  headVerbs: { ...HEAD_VERBS },
  filler: [...ASSENT_FILLER],
  counts: { ...ASSENT_COUNTS },
});

/**
 * OWNER-YES-1: a loose assent line: a known head plus only filler, head words and counts. Gives { count, verb } (count
 * null when the line gives none, verb the head's command word or null), or null for any other content word (fail
 * closed) or two different counts.
 */
function looseAssentOf(text) {
  const words = wordsOf(ownerLineKey(text));
  const head = ASSENT_HEADS.find((h) => h.every((w, i) => words[i] === w));
  if (!head) return null;
  let count = null;
  let verb = HEAD_VERBS[head.join(' ')] ?? null;
  for (const w of words.slice(head.length)) {
    const n = /^\d{1,2}$/.test(w) ? Number(w) : ASSENT_COUNTS[w];
    if (n != null) {
      if (count != null && count !== n) return null;
      count = n;
    } else if (HEAD_VERBS[w]) {
      if (verb && verb !== HEAD_VERBS[w]) return null;
      verb = HEAD_VERBS[w];
    } else if (!ASSENT_FILLER.has(w) && !ASSENT_HEADS.some((h) => h.length === 1 && h[0] === w)) return null;
  }
  return { count, verb };
}

/**
 * OWNER-YES-1: the question part of an assistant text: the paragraph with the last "?" and the question paragraphs
 * right before it, without quoted or echoed material (ownWords). Context paragraphs above are not asked about. '' when
 * the text asks nothing.
 */
function questionPart(text) {
  const paras = ownWords(text).split(/\n[ \t]*\n/);
  let end = -1;
  for (let i = paras.length - 1; i >= 0; i -= 1) {
    if (paras[i].includes('?')) {
      end = i;
      break;
    }
  }
  if (end < 0) return '';
  let start = end;
  while (start > 0 && paras[start - 1].includes('?')) start -= 1;
  return paras.slice(start, end + 1).join('\n\n');
}

/**
 * OWNER-YES-1: true when a loose assent (looseAssentOf) answers the question part of line.loose.asked (the main
 * session's last text the owner could have read before the line) for this call: the call has readable ids, all of them
 * among the ids the question part names; a count in the line equals the number of asked ids; the question part names
 * the call's command word (a bare "ok" to "What about T-1?" passes no park T-1) and keeps lineNamesCall's verb rule;
 * a head that is a command word ("approve both") covers only that command. Anything else is false (fail closed).
 */
function looseAssentNamesCall(line, call) {
  const asked = line && line.loose && typeof line.loose.asked === 'string' ? line.loose.asked : null;
  if (!asked) return false;
  const said = looseAssentOf(line.text);
  if (!said) return false;
  const part = questionPart(asked);
  if (!part) return false;
  const c = callIds(call);
  if (c.unreadable || !c.ids.length) return false;
  if (said.verb && said.verb !== c.name) return false;
  const named = askedIds(part);
  if (!named.size || (said.count != null && said.count !== named.size)) return false;
  if (!c.ids.every((id) => named.has(id))) return false;
  if (!lineTokens(part).has(c.name)) return false;
  return lineNamesCall(part, call, { question: true });
}

// OWNER-LINE-LLM-1 (owner 17.12): the hold-back reading (lineHoldsBack: "wait with X-1", "not T-2") is gone. Meaning is
// the orchestrator's call, stated in --reading and kept in the change log next to the line; the code keeps only the
// sure checks (the newest line, one use per call) and the id match as a fast path.

// LANG-WORDS-1 (owner 17.12): the decision word list (NEWER_DECIDES, newerDecides) is gone. Any newer owner chat message,
// in any language, ends reuse of an older loose yes: the older line no longer passes a call on a bare assent. A line or
// a --reading that names the call still passes on any owner line of the 30-minute window (LOCK-GUARD-1 item 2).

/**
 * OWNER-LINE-3: the hidden row approvals.ownerLine: 'ask' (the dialog, as before) or 'strict' (any other value).
 * SEC-EASE-1 (owner 17.12): 'log' (the shipped default in queue.config) is strict, except that an owner line over 30
 * minutes old gives a note line and the call runs, instead of the owner-line-old deny.
 */
const lineMode = (value) => {
  const v = String(value ?? '').trim().toLowerCase();
  return v === 'ask' || v === 'log' ? v : 'strict';
};

module.exports = {
  assentMode,
  ASSENT_KEEP_MS,
  ASSENT_WORDS,
  looseAssentOf,
  questionPart,
  looseAssentNamesCall,
  lineMode,
};
