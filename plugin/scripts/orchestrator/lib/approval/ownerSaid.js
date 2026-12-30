// =============================================================
// approval/ownerSaid.js: the --owner-said and --reading flags (PERM-12B): their text, their split off a call,
// and the owner line key and hash the spend records use. Pure.
// Split out of lib/approvalAsk.js (SPLIT-APPROVAL-1), which re-exports the public names; no behaviour change.
// =============================================================
'use strict';

const { builtIn, byValues } = require('./calls.js');

/** A sha256 hex of a text (the names of the spent record). */
const hashOf = (text) => require('node:crypto').createHash('sha256').update(String(text)).digest('hex');

// OWNER-SAID (owner 10.12): an owner call may carry `--owner-said "<line>"`; the CLI takes it out of the arguments
// (ownerSaidSplit), passes it in RAVENSEAT_OWNER_SAID and the change log keeps it (a record, never a proof). The guard's
// one use: recordedOwnerAnswer.
/** The flag, the environment variable that carries the line to the change log, and its length cap. */
const OWNER_SAID_FLAG = '--owner-said';
const OWNER_SAID_ENV = 'RAVENSEAT_OWNER_SAID';
const OWNER_SAID_MAX = 1000;

/** A chat line folded the way the guard compares it: control characters as spaces, whitespace folded, trimmed; no cap. */
function ownerLineKey(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * OWNER-LINE-LLM-1 (M5): a line folded for the comparison only: ownerLineKey without quote characters (straight and
 * curly, single and double, and the backtick), whitespace folded again. A line that holds a double quote can then be
 * quoted in the shell without it. The stored line (ownerSaidText) keeps its quotes.
 */
const QUOTE_CHARS = /["'`‘-‟«»]/g;
const quoteFolded = (value) => ownerLineKey(String(value ?? '').replace(QUOTE_CHARS, ' '));

/**
 * SHORT-YES-ANY-1 (owner 22.12: case and punctuation never matter): the words of a text for a comparison, lower case,
 * one space between them; '' for an empty text or one of only punctuation, which equals nothing. A symbol (an emoji, $,
 * +) and a % are words of their own, since they carry meaning: "T-1 <thumbs down>" is not "T-1". A combining mark stays
 * in its word (Hindi, Thai), so two words never fold into one another.
 */
const plainWords = (text) =>
  (quoteFolded(text).normalize('NFC').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*|[\p{S}%]/gu) ?? []).join(' ');

/** The chat line as stored: control characters as spaces, whitespace folded, cut to OWNER_SAID_MAX; '' when empty. */
function ownerSaidText(value) {
  const t = ownerLineKey(value);
  return t.length > OWNER_SAID_MAX ? `${t.slice(0, OWNER_SAID_MAX - 1)}…` : t;
}

/**
 * OWNER-LINE-LLM-1: the orchestrator's reading of a plain-language owner line ("Q-1: yes because 'go ahead'"). It rides
 * with --owner-said, never reaches the command, and goes into the change log next to the line (ownerSaidSplit).
 */
const READING_FLAG = '--reading';
/** PL-FINDING-289: room for a round of nine answers with their ids; OWNER_SAID_MAX holds it beside the line. */
const READING_MAX = 600;

/**
 * The arguments without `--owner-said` and `--reading`, the last non-empty line given (raw) and the last non-empty
 * reading, or null for each; a valueless flag is dropped.
 */
function splitSaid(argv) {
  const args = [];
  let raw = null;
  let reading = null;
  const list = Array.isArray(argv) ? argv : [];
  for (let i = 0; i < list.length; i += 1) {
    const x = String(list[i]);
    const flag = [OWNER_SAID_FLAG, READING_FLAG].find((f) => x === f || x.startsWith(`${f}=`));
    if (!flag) {
      args.push(list[i]);
      continue;
    }
    let v = null;
    if (x !== flag) v = x.slice(flag.length + 1);
    else {
      const next = list[i + 1];
      if (next == null || String(next).startsWith('--')) continue;
      v = next;
      i += 1;
    }
    if (!ownerLineKey(v)) continue;
    if (flag === OWNER_SAID_FLAG) raw = String(v);
    else reading = String(v);
  }
  return { args, raw, reading };
}

/** OWNER-LINE-LLM-1: the call's readable --reading (raw), or null (none, empty, or known only at run time). */
function readingOf(call) {
  const { reading } = splitSaid((call.args ?? []).map(String));
  return reading != null && !builtIn(call, reading) ? reading : null;
}

/**
 * Takes `--owner-said` and `--reading` out of argv: { args, said } (the last line, stored form). OWNER-LINE-LLM-1: with
 * a reading, said is `<line> [read as: <reading>]` within OWNER_SAID_MAX, so the change log keeps how the line was read.
 */
function ownerSaidSplit(argv) {
  const { args, raw, reading } = splitSaid(argv);
  if (raw == null) return { args, said: null };
  if (reading == null) return { args, said: ownerSaidText(raw) };
  const r = ownerLineKey(reading);
  const part = ` [read as: ${r.length > READING_MAX ? `${r.slice(0, READING_MAX - 1)}…` : r}]`;
  const line = ownerLineKey(raw);
  const room = OWNER_SAID_MAX - part.length;
  return { args, said: `${line.length > room ? `${line.slice(0, room - 1)}…` : line}${part}` };
}

/** The quoted parts of a reading ('…', "…", ‘…’, “…”), folded, lower case; those with no letter or digit dropped. */
function quotedParts(reading) {
  const out = [];
  for (const m of String(reading ?? '').matchAll(/'([^']+)'|"([^"]+)"|‘([^’]+)’|“([^”]+)”/g)) {
    const q = ownerLineKey(m[1] ?? m[2] ?? m[3] ?? m[4]).toLowerCase();
    if (/[\p{L}\p{N}]/u.test(q)) out.push(q);
  }
  return out;
}

/**
 * READING-BIND-1 r1 (L1): a quoted part of a longer line counts only when it is at least 2 words or 8 characters ('ok' or
 * 'o' is too common to tie a reading to one line; the whole line is quotesWholeLine) and occurs in the folded owner line on word boundaries. Pure.
 */
function quoteInLine(q, line) {
  if (q.split(' ').length < 2 && q.length < 8) return false;
  const at = (i) => i < 0 || i >= line.length || !/[\p{L}\p{N}]/u.test(line[i]);
  for (let i = line.indexOf(q); i >= 0; i = line.indexOf(q, i + 1)) {
    if (at(i - 1) && at(i + q.length)) return true;
  }
  return false;
}

/**
 * SHORT-YES-ANY-1: true when the reading quotes the whole owner line, however short it is ("T-1: merge because 'Ja'"),
 * case and punctuation aside (plainWords). A quote from the first to the last quote mark counts too, for a line with an
 * apostrophe of its own ("D'accord").
 */
function quotesWholeLine(reading, lineText) {
  const line = plainWords(lineText);
  if (!line) return false;
  const text = String(reading ?? '');
  const outer = [/'(.+)'/s, /"(.+)"/s].map((re) => re.exec(text)?.[1]);
  return [...quotedParts(text), ...outer].some((q) => q != null && plainWords(q) === line);
}

/**
 * READING-BIND-1 (review H4): true when a --reading binds the owner line to the call: it names every id the call acts
 * on (ids, lower case; none means false) as a whole word, and it quotes the whole owner line (quotesWholeLine) or a
 * long enough part of it (quoteInLine). A reading for another task, or one that quotes words the owner never wrote, is
 * false. Pure; never throws.
 */
function readingBindsLine(reading, lineText, ids) {
  try {
    if (reading == null || !Array.isArray(ids) || !ids.length) return false;
    const words = new Set(
      String(reading)
        .toLowerCase()
        .split(/[^\p{L}\p{N}_.-]+/u)
        .map((w) => w.replace(/^[.-]+|[.-]+$/g, '')),
    );
    if (!ids.every((id) => words.has(String(id).toLowerCase()))) return false;
    const line = ownerLineKey(lineText).toLowerCase();
    return quotesWholeLine(reading, lineText) || quotedParts(reading).some((q) => quoteInLine(q, line));
  } catch {
    return false; // error-ignored: no pass; the deny names --reading
  }
}

/**
 * OWNER-GUARD-NODIALOG-1 (FR-91, owner 17.12 NO-DIALOG-1): the merge override flags the owner's fresh chat line may pass,
 * like --by owner: a merge guard stop and a missing review are git-revertible. The red base and red gate forces, a
 * secret, a partial delivery and the rest keep their own path.
 */
const OWNER_FLAGS = Object.freeze(['--allow-guard', '--allow-unreviewed']);

/**
 * SECRET-YES-1: with merge.deliver pull-request a merge sends the branch to GitHub, which no one can take back, so this flag
 * needs the owner's line there. findings.js puts the mode on the call (`deliver`): none or 'local' is local, any other word
 * or null (unread) counts as pull-request.
 */
const SECRET_FLAG = '--allow-secret';
const sendsBranch = (call) => call?.deliver !== undefined && call.deliver !== 'local';
function secretCall(call, o) {
  return o?.rule === 'override-flag' && String(call?.name ?? '') === 'merge' && sendsBranch(call) && (o.flags ?? []).map(String).includes(SECRET_FLAG);
}

/** The codes of findings (lib/secretScan.js holdCode) a text names, each once. */
const secretCodes = (text) => [...new Set(String(text ?? '').toLowerCase().match(/\bsecret [0-9a-f]{12}\b/g) ?? [])];
/**
 * The question to put to the owner about the findings in one task: a plain yes to it is enough (assent.js yesCovers). null when
 * the text does not name the one code: a yes to a question without it does not count.
 */
function secretQuestion(id, text) {
  const [code, ...more] = secretCodes(text);
  return code && !more.length ? `Is the possible secret in ${id} (${code}) a false alarm?` : null;
}

/**
 * OWNER-GUARD-NODIALOG-1: true when this override-flag call (calls.js overrideOf rule override-flag) is a merge whose
 * every override flag is in OWNER_FLAGS, or the one flag of a secretCall, and whose every --by (if any) is exactly owner.
 * Such a call passes on the owner's fresh line quoted in --owner-said (one pass per line and call) and is denied, never
 * asked, otherwise.
 */
function flagOwnerCall(call, o) {
  if (o?.rule !== 'override-flag' || String(call?.name ?? '') !== 'merge') return false;
  const flags = Array.isArray(o.flags) ? o.flags.map(String) : [];
  const own = secretCall(call, o) ? [SECRET_FLAG] : OWNER_FLAGS;
  if (!flags.length || !flags.every((f) => own.includes(f))) return false;
  return byValues((call.args ?? []).map(String)).every((v) => v === 'owner');
}

module.exports = {
  OWNER_FLAGS,
  SECRET_FLAG,
  sendsBranch,
  secretCall,
  secretCodes,
  secretQuestion,
  flagOwnerCall,
  hashOf,
  OWNER_SAID_FLAG,
  OWNER_SAID_ENV,
  OWNER_SAID_MAX,
  ownerLineKey,
  ownerSaidText,
  quoteFolded,
  plainWords,
  splitSaid,
  readingOf,
  readingBindsLine,
  ownerSaidSplit,
};
