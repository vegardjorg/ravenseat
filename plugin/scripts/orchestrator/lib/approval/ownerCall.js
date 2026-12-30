// =============================================================
// approval/ownerCall.js: the owner's chat line as the answer for one call: the call key, one pass per line and
// call, the recorded answer, the line owner call and the chat path call (chatCall). Pure.
// Split out of lib/approvalAsk.js (SPLIT-APPROVAL-1), which re-exports the public names; no behaviour change.
// =============================================================
'use strict';

const NAMES = require('../productNames.js');
const SC = require('../shellCommands.js');
const { flagName, byValues, OWNER_ANSWER_COMMANDS, builtIn } = require('./calls.js');
const { hashOf, OWNER_SAID_FLAG, ownerLineKey, quoteFolded, plainWords, splitSaid, readingOf, flagOwnerCall, SECRET_FLAG, sendsBranch, secretCodes, secretQuestion } = require('./ownerSaid.js');
const { applyFileIds, applyFileNamed, unnamedFileIds, otherCommands, commandLeadsIds, callIds, lineTokens, namesId, ownWords, BARE_ASSENTS, URL_WORD, hasQuestionMark } = require('./ownerLine.js');
const { ASK_ID, bulkDecideBlocked, recommendedOwnerCall, editGrantsProtected, grantsProtected, grantUnreadable, grantFiles, lineFileWords, lineNamesGrant, lineNamesGrantTask, readingNamesGrantIds } = require('./grants.js');

/**
 * True only when every segment is the bare CLI word with plain argv (no env prefix, path, redirection, substitution,
 * escape, pipe or `&`): the owner line's explicit allow skips Claude Code's prompt for the whole line.
 */
function bareOwnerLine(text, count) {
  const segs = SC.segments(String(text ?? ''), true);
  if (!segs.length || segs.length !== count) return false;
  for (const s of segs) {
    if (s.afterPipe || s.afterAmp || s.openParen) return false;
    const t = s.text;
    if (!NAMES.isCliName(t.split(/\s/)[0])) return false;
    let quote = null;
    for (const c of t) {
      if (quote === "'") {
        if (c === "'") quote = null;
      } else if (quote === '"') {
        if (c === '"') quote = null;
        else if (c === '$' || c === '`' || c === '\\') return false;
      } else if (c === "'" || c === '"') quote = c;
      else if ('<>$`\\|&*?[]{}~'.includes(c)) return false;
    }
    if (quote) return false;
  }
  // Separators: only `;`, `&&`, `||` and newlines.
  const bare = String(text).replace(/'[^']*'|"[^"$`\\]*"/g, '');
  return !/[(){}`]|(^|[^&])&(?!&)|(^|[^|])\|(?!\|)/.test(bare);
}

/**
 * PERM-12D: one owner call's spend key: the command and its words without --owner-said, split on `=` and commas,
 * trimmed, lower-cased, deduped and sorted (folding only ever merges calls: fail closed).
 * Known limit (KS-S23, review security#3 L2): an extra no-op word makes a new key, so "the same call twice asks" can be
 * dodged with a dummy flag. Accepted: the commands an owner line passes are idempotent (approve, continue ...), and a
 * critical item never passes, whatever its key.
 * FIX-REVIEW-1812B-1: on Windows a value `/c/x` is read as `c:/x` (as ownerLine.js readApplyFile): Git Bash converts it
 * before the CLI sees its argv, while the hook reads the line as typed, and both must give one key. `platform`: tests.
 * Known limit: other Git Bash mounts (/tmp/x) are not converted here, so such a call's receipt is not found and the
 * line stays spent (fail closed).
 */
function callKey(call, { platform = process.platform } = {}) {
  const { args } = splitSaid((call.args ?? []).map(String));
  const pieces = [];
  for (const raw of args.map(String)) {
    const eq = raw.startsWith('-') ? raw.indexOf('=') : -1;
    const parts = eq > 0 ? [raw.slice(0, eq), ...raw.slice(eq + 1).split(',')] : raw.startsWith('-') ? [raw] : raw.split(',');
    for (const p of parts) {
      const low = p.trim().toLowerCase();
      const v = platform === 'win32' ? low.replace(/^\/([a-z])(?=\/)/, '$1:') : low;
      if (v) pieces.push(v);
    }
  }
  return `${String(call.name ?? '').toLowerCase()}\u0000${[...new Set(pieces)].sort().join('\u0000')}`;
}

/** OWNER-LINE-LLM-1 r3 (P0-4): one call's identity across shell readings: its command and its ids (none: never a copy). */
function variantKey(call) {
  const c = callIds(call);
  return c.ids.length ? `${c.name}\u0000${[...c.ids].sort().join(',')}` : null;
}

/**
 * The owner's latest chat message (a string, `{ text, key }` or a function, called once through memo) as
 * `{ text, key }`, or null; key is the transcript uuid, else a hash of the text.
 */
function ownerLineFrom(ownerLine, memo) {
  if (memo.done) return memo.value;
  memo.done = true;
  try {
    const v = typeof ownerLine === 'function' ? ownerLine() : ownerLine;
    const text = typeof v === 'string' ? v : v && typeof v === 'object' && typeof v.text === 'string' ? v.text : null;
    if (text == null || !ownerLineKey(text)) memo.value = null;
    else {
      const key = v && typeof v === 'object' && typeof v.key === 'string' && v.key ? v.key : `text:${hashOf(ownerLineKey(text))}`;
      // HF-FLOW-C: the assistant's last text before the line (ownerAnswerOf), kept only as a string.
      const asked = v && typeof v === 'object' && typeof v.asked === 'string' && v.asked ? v.asked : null;
      memo.value = asked ? { text, key, asked } : { text, key };
      // LOCK-GUARD-1: the line's time (ms), when the reader knows it (ownerAnswerOf); no time = age unknown.
      if (v && typeof v === 'object' && Number.isFinite(v.at)) memo.value.at = v.at;
      // OWNER-YES-1: the loose reading (ownerAnswerOf): the question the owner could have read, and the older lines.
      const loose = v && typeof v === 'object' && v.loose && typeof v.loose === 'object' ? v.loose : null;
      if (loose) {
        memo.value.loose = {
          asked: typeof loose.asked === 'string' && loose.asked ? loose.asked : null,
          ...(typeof loose.list === 'string' && loose.list ? { list: loose.list } : {}), // YES-LIST-1: yesCoversList
          ...(Number.isFinite(loose.askedAt) ? { askedAt: loose.askedAt } : {}), // MERGE-YES-PLAIN-1: when it was asked
          earlier: Array.isArray(loose.earlier) ? loose.earlier.filter((e) => e && typeof e.text === 'string' && typeof e.key === 'string' && e.key) : [],
        };
      }
    }
  } catch {
    memo.value = null; // error-ignored: no owner message known; the question stays
  }
  return memo.value;
}

/** OWNER-SPENT-DENY-1: the answer of an ownerSpend whose owner line already gave its one pass (spend.js SPENT_ALREADY). */
const SPENT = 'spent';
/** OWNER-SPENT-DENY-1: where spendOnce keeps why a key gave no pass, beside the key's boolean in the same map. */
const whyKey = (key) => `${key}\u0001why`;

/**
 * Spends the owner message key through ownerSpend, once per key per overrideFinding call; true only on a first spend.
 * OWNER-SPENT-DENY-1: ownerSpend answers true, SPENT (already spent), or a reason the record was not written; any other
 * no-pass answer (false, a throw, no ownerSpend) is kept as a reason too (spendWhy).
 */
function spendOnce(ownerSpend, key, spent) {
  if (spent.has(key)) return spent.get(key);
  let ok = false;
  let why = null;
  try {
    if (typeof ownerSpend !== 'function') why = 'no spend record is wired';
    else {
      const r = ownerSpend(key);
      ok = r === true;
      if (!ok) why = typeof r === 'string' && r ? r : 'the spend record gave no pass';
    }
  } catch {
    ok = false; // error-ignored: not spent, so no pass; the question stays
    why = 'the spend record could not be read';
  }
  spent.set(key, ok);
  if (!ok) spent.set(whyKey(key), why);
  return ok;
}

/** OWNER-SPENT-DENY-1: why spendOnce gave key no pass (SPENT or a reason), or null when it passed or never ran. */
function spendWhy(spent, key) {
  return spent?.get?.(key) === false ? (spent.get(whyKey(key)) ?? 'the spend record gave no pass') : null;
}

/**
 * PERM-12B: true when this override-by-owner call (every --by exactly owner) carries a readable --owner-said equal to
 * the owner's latest chat message (ownerLineKey), names no ask-<n>, is no bulk decide and grants no protected file.
 */
function recordedOwnerAnswer(call, o, ownerSaid, protectedPaths = [], grantDialog = true) {
  if (typeof ownerSaid !== 'string' || !ownerLineKey(ownerSaid)) return false;
  // OWNER-GRANT-LINE-1: a line naming the task id and every granted file is the owner's mark for a protected grant.
  // OWNER-LINE-LLM-1 (FR-132): or the orchestrator's --reading that names the task id (the files need no quoting).
  // PHONE-PATH-1: or the owner's line names the task id (or a granted file) and the --reading names the task id.
  const marked =
    grantDialog &&
    (lineNamesGrant(ownerSaid, call, protectedPaths) || readingNamesGrant(call, protectedPaths) || lineNamesGrantTask(ownerSaid, call, protectedPaths));
  if (!lineOwnerCall(call, o, protectedPaths, grantDialog && !marked)) return false;
  // PHONE-PATH-1: a decide --apply file passes only when the line or the reading names every id the file answers.
  if (String(call.name ?? '') === 'decide' && bulkDecideBlocked((call.args ?? []).map(String)) && !applyFileNamed(call, ownerSaid)) return false;
  const { raw } = splitSaid((call.args ?? []).map(String));
  return raw != null && sameOwnerLine(raw, ownerSaid);
}

/**
 * True when the --owner-said value has every word of the owner's line and no other. SHORT-YES-ANY-1 (owner 22.12): case,
 * punctuation and spacing never matter (plainWords); a line with no word in it (empty, only punctuation) equals nothing.
 */
function sameOwnerLine(said, line) {
  const a = plainWords(said);
  return a !== '' && a === plainWords(line);
}

/**
 * OWNER-LINE-PLAIN-1 r2: true when an --owner-said that is not the owner's line (sameOwnerLine) holds only words that
 * stand in it in one piece (case and punctuation aside). It passes nothing: it only picks the text that hands the whole
 * line back (findings.js ownerLinePartDeny), so the call runs again on all of it. Pure.
 */
function quotesPart(said, line) {
  const part = plainWords(said);
  return part !== '' && !sameOwnerLine(said, line) && ` ${plainWords(line)} `.includes(` ${part} `);
}

/** SHORT-YES-ANY-1: the longest owner line (words, characters) readyReading takes as a short answer. */
const SHORT_WORDS = 3;
const SHORT_CHARS = 40;

/**
 * OWNER-NUMBERS-READY-1: words (plainWords form) and, for scripts that write no space between words, parts of words that
 * say no, wait or except. A line with one gets no ready --reading. They only take a text away, never pass a call, so a
 * word that also means something else is safe here. Known limit: with no numbers, a no in a word not listed still gets the
 * ready step (with numbers: PICK_WORDS), whose text says not to run it on a no; a yes with a listed word ("Inga problem") gets the general text. Romanian "nu"
 * is left out: in Danish and Swedish it means now ("Ja, nu").
 */
const NO_WORDS = new Set(
  (
    'no nope nah not non none never nothing dont don t cannot cant wont neither nor without except but wait stop hold pause later skip drop cancel reject decline refuse deny only unless postpone defer exclude excluding forget ignore ' +
    'nei nej ikke ikkje inte ingen inga intet ingenting aldri aldrig verken uten uden utan unntatt unntak men vent vänta stopp stans avslå avslår avslag avvis avbryt utsett hopp dropp senere seinere senare avvent avvente vente venter utenom bortsett glem neppe kun bare utelat ekskluder ignorer endast bara ' +
    'nein nicht nichts kein keine keinen nie niemals ohne außer aber warte warten später ablehnen nee niet geen nooit maar wacht zonder nur alleen ' +
    'pas jamais rien aucun sauf sans mais attends attendez refuser nada nunca ningún ninguno sin pero salvo espera não nao nem mas sem espere niente mai ma senza aspetta seulement solo sólo ' +
    'nie ne нет не ни ні стоп подожди ei älä hayır hayir değil όχι δεν μη لا ليس לא नहीं मत tidak jangan bukan không đừng 안 👎 ❌ ⛔ 🛑 ✋ 🚫'
  ).split(' '),
);
const NO_PARTS = /[不否没沒別别勿]|いいえ|いや|ない|ません|だめ|ダメ|やめ|待|아니|않|말고|ไม่/u;
/** True when the plain words of a line hold a word that says no, wait or except. */
const saysNo = (words) => NO_PARTS.test(words) || words.split(' ').some((w) => NO_WORDS.has(w));

/** A numbered list item, an id in it (as assent.js idsIn, with a dotted part), a run of ids it starts with, and its advice. */
const LIST_ITEM = /^[ \t]*(?:[-*#]+[ \t]+)?(\d{1,2})[.):][ \t]+(.*)$/;
/** EXT-GUARDS-1: LIST_ITEM as written, also in a block quote, code marks, quotes or bold (`**2.**` and `**2**.`). */
const RAW_POINT = /^[ \t>`~"“*_#+-]*\d{1,2}[*_`]*[.):](?=[\s*_`"”]|$)/gm;
const LIST_ID = String.raw`(?<![\w/.-])[A-Za-z]\w*(?:-\w+)+(?:\.\w+)*(?![\w/-])`;
const LIST_LEAD = new RegExp(String.raw`^\W*${LIST_ID}(?:\s*(?:,|&|\bog\b|\band\b)\s*${LIST_ID})*`);
const LIST_ADVICE = /\b(?:recommend\w*|rec|anbefal\w*)\b/i;
/** LIST-END-1: private use characters proposalList marks a line with: at the end of an indented one, in place of a quoted question. */
const INDENTED = '\uE000';
const QUOTED_ASK = '\uE001';
/** The reply hint at the end of a line ("Reply: ..."); the mark of an indented line stays. */
const REPLY_HINT = /\b(?:reply|svar)\s*:[^\r\n\uE000]*/gi;
/** The ids an item is about: those it starts with, else the only one it names. */
function itemIds(text) {
  const ids = (t) => [...new Set((t.match(new RegExp(LIST_ID, 'g')) ?? []).filter((w) => /\d/.test(w) || w === w.toUpperCase()))];
  const lead = ids(LIST_LEAD.exec(text)?.[0] ?? '');
  const all = ids(text);
  return lead.length ? lead : all.length === 1 ? all : [];
}

/**
 * YES-LIST-1 (FR-273): the numbered list of proposals a text of the session shows last: [{ n, ids }], one per item with an id
 * and a recommendation ("1. **T-1:** fix the link. Rec: yes."), or null. In the session's own words (ownWords: a list shown
 * as a quote or code is none). null too when the text asks something outside the list: a yes may then answer that. A
 * question on a line of its own, not indented, right under the last item is outside it, and so is one set as a block quote
 * after the last item, unless it is indented with no blank line before it (LIST-END-1). A list with no recommendations (a
 * status list) is no proposal. null as well when an item that is no proposal asks something (EXT-GUARDS-1).
 */
function proposalList(text) {
  let items = [];
  const rest = [];
  let cur = null;
  let quoted = ''; // '?' when a block quote after the newest item asks something
  let under = false; // only indented lines since the newest item, so an indented quote is still a part of it
  // LIST-END-1: ownWords blanks out code and quotes, so what the line was is marked on it first: its indent, a quoted question.
  const marked = String(text ?? '')
    .replace(/\*\*/g, '')
    .replace(/^([ \t]*)>.*$/gm, (line, indent) => (indent && INDENTED) + (hasQuestionMark(line.replace(REPLY_HINT, '')) ? QUOTED_ASK : ''))
    .replace(/^[ \t]+\S.*$/gm, `$&${INDENTED}`);
  const own = ownWords(marked).replace(REPLY_HINT, '');
  for (const raw of own.split(/\r?\n/)) {
    const line = raw.replaceAll(INDENTED, '');
    const m = LIST_ITEM.exec(line);
    under = Boolean(m) || (under && raw.includes(INDENTED));
    if (m) {
      if (Number(m[1]) === 1) {
        rest.push(...items.map((x) => x.text));
        items = [];
      }
      items.push((cur = { n: Number(m[1]), text: m[2] }));
      quoted = '';
    } else if (line === QUOTED_ASK) {
      cur = null;
      if (!under) quoted = '?';
    } else if (cur && line.trim()) {
      cur.text += ` ${line.trim()}`;
      if (!raw.includes(INDENTED)) cur.under = `${cur.under ?? ''}\n${line}`;
    } else {
      cur = null;
      rest.push(line);
    }
  }
  rest.push(items.at(-1)?.under ?? '', quoted);
  if (hasQuestionMark(rest.join('\n')) || new Set(items.map((x) => x.n)).size !== items.length) return null;
  const list = items.filter((x) => LIST_ADVICE.test(x.text)).map((x) => ({ n: x.n, ids: itemIds(x.text) })).filter((x) => x.ids.length);
  // EXT-GUARDS-1: a yes may answer a point left out here when it asks something. A point can stand in a quote or code, which
  // ownWords drops, so the points are counted in the raw text; with one left out, a question mark on any raw line counts.
  const others = items.filter((x) => !list.some((l) => l.n === x.n));
  const points = String(text ?? '').match(RAW_POINT) ?? [];
  if (others.some((x) => hasQuestionMark(x.text)) || (points.length > list.length && String(text).split(/\r?\n/).some(hasQuestionMark))) return null;
  return list.length ? list : null;
}

/**
 * YES-LIST-1: true when the owner's message is only a yes ("som anbefalt", "ja", "1-3 ja") to the newest numbered list of
 * proposals (line.loose.list, transcript.js) and every id this resolve or decide answers is one the list named, in an item
 * the yes is for. Each item is read as the question assent.js yesCovers knows, so what counts as a yes has one rule.
 */
function yesCoversList(line, call, ids) {
  if (!['resolve', 'decide'].includes(String(call?.name ?? '')) || !ids?.length) return false;
  const list = proposalList(line?.loose?.list);
  if (!list) return false;
  const asked = list.map((x) => `${x.n}. ${x.ids.join(', ')}?`).join('\n');
  return require('./assent.js').yesCovers({ text: line.text, loose: { asked } }, call, { ids });
}

/**
 * The only words a line that picks numbers may have beside them for a ready yes: yes, as recommended, thanks, and small
 * words that join or point. Any other word may be an exception in some language ("alla utom 2"), so it takes the ready
 * text away, as a no does. Never add a word that can turn a pick around (from, minus, without). It passes no call.
 */
const PICK_WORDS = new Set(
  (
    'yes yep yeah ok okay sure agreed approve approved go ahead do it take as recommended recommend recommendation please thanks to on for of the and both all item items point points question questions ' +
    'ja jo jepp japp jada greit godkjent godkjenn godkjenner godkänd godkänn godkänner godkendt godkend kjør ta følg som anbefalt anbefalte anbefaling anbefalingen anbefalet rekommenderat rekommenderas enligt rekommendation takk tack tak til till på og och både begge alle alla punkt ' +
    'wie empfohlen bitte danke zu und für zoals aanbevolen en ' +
    'oui d accord comme conseillé recommandé merci et pour sí como recomendado gracias y sim obrigado e sì come consigliato grazie да はい 好 是 同意 네 👍 🏻 🏼 🏽 🏾 🏿 ✅ 👌'
  ).split(' '),
);
/** True when the plain words of a line hold a word that is neither a number nor one of PICK_WORDS. */
const hasUnknown = (words) => words.split(' ').some((w) => !/^\p{N}+$/u.test(w) && !PICK_WORDS.has(w));

/**
 * True when a mark before a number can mean minus, which plainWords drops: after a word ("alle - 2", "all / 2", "alle- 2"),
 * after a range ("1-8 - 2", "1 - 8 - 2") or where the numbers make no range ("8 - 2"). Between two numbers that make one
 * ("1 - 3") or after the numbers ("1,3 - ja takk") it is no exception.
 */
function markBeforeNumber(said) {
  let open = false; // a word or a range stands before: a mark now takes something away from it
  let mark = false;
  let from = 0;
  for (const token of said.split(/[\s,、，]+/).filter(Boolean)) {
    const [first, end] = (token.match(/\p{N}+/gu) ?? []).map(Number);
    if (first !== undefined) {
      if (mark && (open || first <= from)) return true;
      open = mark || end !== undefined;
      mark = false;
      from = first;
    } else if (!plainWords(token)) mark ||= /[\p{Pd}−/\\]/u.test(token); // "&" adds, it takes nothing away
    else {
      open = true;
      mark = /[\p{Pd}−/\\]$/u.test(token);
    }
  }
  return false;
}

/** OWNER-NUMBERS-READY-1: a number as an owner picks one: "1", "3.", "2)", "1-3". An id, a time or a version is none. */
const PICK_NUMBER = /^\(?\d{1,2}(?:[-–]\d{1,2})?[.):]?$/;

/**
 * OWNER-NUMBERS-READY-1: true when the line is 1 to SHORT_WORDS words beside any picked numbers ("Ja", "1,3 som anbefalt").
 * One word between two numbers ("1 og 4") joins them and is not counted, so numbers alone say nothing about yes or no.
 */
function shortAnswer(said) {
  if (said.length > SHORT_CHARS) return false;
  let shape = '';
  for (const token of said.split(/[\s,、，]+/)) {
    if (PICK_NUMBER.test(token)) shape += 'n';
    else if (/\p{N}/u.test(token)) return false;
    else shape += 'w'.repeat(plainWords(token).split(' ').filter(Boolean).length);
  }
  const words = shape.replace(/(?<=n)w(?=n)/g, '').replace(/n/g, '').length;
  return words >= 1 && words <= SHORT_WORDS;
}

/** A question mark, or a character that does not stand as typed inside a printed "...": such a line is not printed to copy. */
const NOT_TO_COPY = /[?？؟\u{37e}"“”„`$\\%@]/u;

/**
 * What the ready texts read from a short owner line: { said, reading, picks }. reading: the flag to copy, or null when
 * the line gives the call's ids another command (commandLeadsIds), has a known no (saysNo) or, beside picked numbers, an unknown word (hasUnknown) or a mark before a number
 * (markBeforeNumber); picks: the line has numbers. null when the line is long, an English assent, a question, only numbers ("1 og 4"), has another number, a character a shell may change or a secret-looking value, or
 * when the call has a --reading or its ids cannot be read. Never throws.
 */
function readyOf(call, line) {
  try {
    const said = ownerLineKey(line?.text);
    const words = plainWords(said);
    if (splitSaid((call.args ?? []).map(String)).reading != null || !words || BARE_ASSENTS.has(words)) return null;
    if (!shortAnswer(said) || NOT_TO_COPY.test(said)) return null;
    if (require('../askBundle.js').redact(said).text !== said) return null;
    const c = callIds(call);
    const ids = applyFileIds(call) ?? (c.unreadable ? [] : c.ids);
    if (!ids.length) return null;
    const picks = /\p{N}/u.test(said);
    const otherOrder = otherCommands(line.text, call).length > 0 && !commandLeadsIds(line.text, call); // as besideStep
    const reading = otherOrder || saysNo(words) || (picks && (hasUnknown(words) || markBeforeNumber(said))) ? null : `--reading "${ids.map((id) => String(id).toUpperCase()).join(', ')}: yes to this call because '${said}'"`;
    return { said, reading, picks };
  } catch {
    return null; // error-ignored: the text keeps its general --reading form
  }
}

/** The --reading form to fill in, for a line with no ready one. */
const GENERAL_READING = `--reading "<ID>: <choice> because '<the owner's words>'"`;

/**
 * SHORT-YES-ANY-1: one ready --reading to copy, for a call with none whose owner line is short and in words the code does
 * not know ("Ja", "Som anbefalt", OWNER-NUMBERS-READY-1: "1,3 som anbefalt"), or null (readyOf). A short line with a
 * known no gives the general form, never a ready yes, so the note about a call that ran (findings.js) keeps its "if it is
 * a no, undo this call". The line may be a no in other words too: the texts say so. Never throws.
 */
function readyReading(call, line) {
  const r = readyOf(call, line);
  if (!r) return null;
  if (!r.reading) return { said: r.said, flag: GENERAL_READING };
  return { said: r.said, flag: `${r.reading}${r.picks ? ' (only when this call is one of the items its numbers pick)' : ''}` };
}

/** Stands before the ids of a next step: a held text is cut at its end (noDialog.js HELD_MAX), and this must survive. */
const ON_A_NO = 'if it is a no or about something else, do not run it';

/** SHORT-YES-ANY-1: the next step with the ready --reading, or null; withSaid: the --owner-said to add beside it. */
function readyFlagStep(call, line, withSaid = false) {
  const r = readyOf(call, line);
  if (!r?.reading) return null;
  const flags = `${withSaid ? `${OWNER_SAID_FLAG} "${r.said}" ` : ''}${r.reading}`;
  const which = r.picks ? ', which must be one of the items its numbers pick' : '';
  return `if the owner's line "${r.said}" says yes to this call${which} (${ON_A_NO}), run it again with ${flags}`;
}

/**
 * The same step for a line that names the call's ids beside another command word ("Merge T-1 and then start T-2"), or null.
 * Two command words pass nothing by themselves (ownerLine.js lineNamesCall), so the session states its reading. Its own
 * words are ready to copy only when the call's command word leads each of its ids (commandLeadsIds) and the line has no
 * known no (saysNo); any other line gets the form to fill in.
 */
function besideStep(call, line, withSaid = false) {
  if (!otherCommands(line?.text, call).length) return null;
  const said = ownerLineKey(line.text);
  const words = plainWords(said.replace(/(?<![\w'’])t(?=-\d)/gi, ' ')); // the t of T-1 is not the t of "don't"
  const copy = said.length <= 200 && commandLeadsIds(line.text, call) && !saysNo(words) && !NOT_TO_COPY.test(said) && require('../askBundle.js').redact(said).text === said;
  const quote = copy ? said : "<the owner's words>";
  const reading = `--reading "${callIds(call).ids.map((id) => `${id.toUpperCase()}: ${call.name}`).join(', ')} because '${quote}'"`;
  return `if the owner's line says yes to this call (${ON_A_NO}), run it again with ${withSaid ? `${OWNER_SAID_FLAG} "${quote}" ` : ''}${reading}`;
}

/**
 * The next step for a held call: readyFlagStep, else the general --reading with the same warning, so a hold on any known
 * owner line says what to do on a no. null with no owner line. Never throws.
 */
function readyStep(call, line) {
  const ready = readyFlagStep(call, line);
  if (ready) return ready;
  if (!plainWords(line?.text)) return null;
  let ids = [];
  try {
    // For an answer file only the ids nothing names yet, as the hold lists them (findings.js 'unnamed').
    const c = callIds(call);
    ids = applyFileIds(call) ? unnamedFileIds(call, line.text) : c.unreadable ? [] : c.ids;
  } catch {
    ids = []; // error-ignored: the text keeps the placeholder
  }
  const flag = ids.length ? `--reading "${ids.map((id) => `${String(id).toUpperCase()}: <choice>`).join(', ')}"` : GENERAL_READING;
  return `only if the owner's line answers this call (${ON_A_NO}), add ${flag}`;
}

/**
 * OWNER-LINE-PLAIN-1 r3: true when the --owner-said has a `$` or a leading `@` outside single quotes, so the guard reads
 * it as known only at run time (builtIn) and single quotes are the way through. A `%NAME%` is never literal: false.
 */
const saidNeedsSingleQuotes = (call, raw) => raw != null && builtIn(call, raw) && !/%[A-Za-z_]\w*%/.test(raw);
/** The cause and the next step of that hold; it never says to just run again (the message may be a no). */
const SINGLE_QUOTES_WHY = 'its --owner-said holds a $ or a leading @ outside single quotes, which a shell may change';
const SINGLE_QUOTES_FIX = "if the message says yes to this call, run the same call with it in single quotes ('...'), its own quote marks left out";

/**
 * OWNER-LINE-LLM-1 r3 (M1, owner 17.12: "Should my reading name each protected file, with your line staying a plain
 * yes? Ok"): true when the reading names the task ids (readingNamesGrantIds) and every protected file the grant gives,
 * by its path or its file name (case and slashes folded). Files that are not protected need not be named. Never throws.
 */
function readingNamesGrant(call, protectedPaths = []) {
  try {
    if (!readingNamesGrantIds(call, protectedPaths)) return false;
    const name = String(call?.name ?? '');
    const args = splitSaid((call?.args ?? []).map(String)).args.map(String);
    const files = grantFiles(name, args);
    if (!files) return false;
    const fold = (p) => String(p).trim().replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
    const words = new Set([...lineFileWords(fold(readingOf(call)))].map(fold));
    return files.every((f) => {
      if (!editGrantsProtected(['--add-files', f], protectedPaths)) return true;
      const n = fold(f);
      return words.has(n) || words.has(n.split('/').pop());
    });
  } catch {
    return false; // error-ignored: the grant keeps its dialog
  }
}

/**
 * SEC-EASE-1 (FR-101): true when the call is an `add --by owner` that grants no protected file and whose files the guard
 * can read (add --file, a run-time word, a --json that does not parse keep their dialog). Never throws.
 */
function addOnly(call, o, protectedPaths = []) {
  if (String(call?.name ?? '') !== 'add' || o?.rule !== 'override-by-owner') return false;
  const args = splitSaid((call?.args ?? []).map(String)).args.map(String);
  if (args.some((x) => ASK_ID.test(x))) return false;
  return !grantUnreadable('add', args, protectedPaths) && !grantsProtected('add', args, protectedPaths);
}

/** OWNER-LINE-LLM-1 r3 (M1): true when the call grants a protected file (readable files). */
function protectedGrant(call, protectedPaths = []) {
  const name = String(call?.name ?? '');
  if (name !== 'edit' && name !== 'add') return false;
  const args = splitSaid((call?.args ?? []).map(String)).args.map(String);
  return !grantUnreadable(name, args, protectedPaths) && grantsProtected(name, args, protectedPaths);
}

/**
 * HIGH-2138-1 H4: the calls questionGrantFiles found to grant protected files, so the spent-line deny
 * (ownerLineSpentDeny) points them to a new owner line, as a task grant, and never to a decide that is spent too.
 */
const QUESTION_GRANTS = new WeakSet();
/** OWNER-SPENT-DECIDE-1 (H4W): the question ids (lower case) a FILE GRANT answer call answers, word ids mapped. */
const ANSWER_IDS = new WeakMap();

/** OWNER-SPENT-DECIDE-1 (H4W): the file decide keeps its last printed list in (cli/decide.mjs LAST_LIST_FILE). */
const DECIDE_LIST_FILE = 'decide-last-list.json';

/**
 * OWNER-SPENT-DECIDE-1 (H4W): the list `decide` printed last ({ ids }), read from the data folder folderOf() names, or
 * null when there is none. The push guard's decideList option (ownerAnswerOptions). Never throws.
 */
function decideListAt(folderOf) {
  try {
    const folder = typeof folderOf === 'function' ? folderOf() : folderOf;
    if (typeof folder !== 'string' || !folder) return null;
    const v = JSON.parse(require('node:fs').readFileSync(require('node:path').join(folder, DECIDE_LIST_FILE), 'utf8'));
    return Array.isArray(v?.ids) ? { ids: v.ids.map(String) } : null;
  } catch {
    return null; // error-ignored: no list, so decide refuses list numbers too and applies nothing
  }
}

/** FIX-APPROVAL-IDS-1: cli/context.mjs val(): the word after the first exact `name`, or undefined (decide reads this one). */
const cliVal = (args, name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

/**
 * FIX-APPROVAL-IDS-1 (H10, M9): the ids `decide --apply-recommended` applies, read the way cli/decide.mjs pickIds and
 * bulkPlan read them: the first exact --ids and --except words; "explain " at the START of --ids applies nothing ([]);
 * "all except <x>" and --except drop exactly the ids decide skips (bulkPlan compares exactly, so `--except q-1` never
 * drops `Q-1`); a list word (all, 3, 1-5) maps through the list decide printed last. null when decide would apply
 * nothing or the guard cannot tell what it applies: no --ids, a run-time word, a list word with no list or out of range,
 * or nothing left after the exclusions.
 */
function recommendedIds(args, decideList) {
  const idsText = cliVal(args, '--ids');
  const exceptText = cliVal(args, '--except');
  if (!String(idsText ?? '').trim()) return null;
  if ([idsText, exceptText].some((v) => v != null && SC.isBuiltWord(String(v)))) return null;
  let words = String(idsText).trim();
  let exceptWords = String(exceptText ?? '').trim();
  if (/^explain\s+/i.test(words)) return [];
  const all = /^all(?:\s+except\s+(.+))?$/i.exec(words);
  if (all) {
    words = 'all';
    if (all[1]) exceptWords = [exceptWords, all[1]].filter(Boolean).join(',');
  }
  const split = (s) => s.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
  const positional = (t) => /^\d+(?:-\d+)?$/.test(t) || t.toLowerCase() === 'all';
  let list = [];
  if ([...split(words), ...split(exceptWords)].some(positional)) {
    const v = typeof decideList === 'function' ? decideList() : decideList;
    if (!Array.isArray(v?.ids)) return null;
    list = v.ids.map(String);
  }
  const map = (tokens) => {
    const out = [];
    for (const t of tokens) {
      if (t.toLowerCase() === 'all') out.push(...list);
      else if (/^\d+(?:-\d+)?$/.test(t)) {
        const [from, to = from] = t.split('-').map(Number);
        if (from < 1 || to > list.length || from > to) return null;
        for (let n = from; n <= to; n += 1) out.push(list[n - 1]);
      } else out.push(t);
    }
    return out;
  };
  const ids = map(split(words));
  const except = map(split(exceptWords));
  if (!ids || !except) return null;
  const skip = new Set(except);
  const kept = [...new Set(ids.filter((id) => !skip.has(id)).map((id) => String(id).toLowerCase()))];
  return kept.length ? kept : null;
}

/**
 * OWNER-SPENT-DECIDE-1: the question ids (lower case) an owner answer call answers: `resolve <id> --choice|--answer`;
 * `decide --apply-recommended --ids <ids>` with decide's own words (H4W: "all", "3", "1-5", "all except 4") mapped
 * through the list decide printed last (decideList(): { ids } or null), as cli/decide.mjs pickIds maps them
 * (recommendedIds); FIX-APPROVAL-IDS-1 (H10): `decide --apply <file> --digest <hex>` answers the ids of its bound file
 * (applyFileIds). The command is picked as cli/decide.mjs main picks it (--seen, then --apply-recommended, then --apply,
 * exact words). null (fail closed) when the call acts but the guard cannot read its ids, or it would apply none: the
 * guard then never passes it on an owner line (findings.js). [] for a call that answers nothing (explain, a list, Seen,
 * any other command). Never throws.
 */
function answerIds(call, decideList = null) {
  try {
    const name = String(call?.name ?? '');
    const args = splitSaid((call?.args ?? []).map(String)).args.map(String);
    const flagged = (f) => args.some((x) => flagName(x) === f);
    if (name === 'resolve') return flagged('--choice') || flagged('--answer') ? callIds(call).ids : [];
    if (name !== 'decide' || args.includes('--seen')) return [];
    if (args.includes('--apply-recommended')) return recommendedIds(args, decideList);
    if (args.includes('--apply')) return applyFileIds(call) ?? null;
    return [];
  } catch {
    return null; // error-ignored: no ids read, so the call never passes on a line (fail closed)
  }
}

/** OWNER-LATE-Q-1: an ownership question's id (lib/startChecks.js filesQuestionId: `Q-<task>-FILES`), lower case. */
const FILES_QUESTION = /^q-(.+)-files$/;

/**
 * OWNER-LATE-Q-1: the task ids (lower case) a question belongs to, read only from what names them literally: the task
 * of its options' actions (questionActions: { task }), a `task` field, and the task part of a `Q-<task>-FILES` id. A
 * dotted id (`<task>.fixcap2`, `<task>.plateau1`) is covered by namesId. Never throws.
 */
function questionTaskIds(id, q) {
  const out = new Set();
  const add = (v) => {
    if (typeof v === 'string' && v.trim()) out.add(v.trim().toLowerCase());
  };
  try {
    if (q && typeof q === 'object') {
      add(q.task);
      const acts = require('../questionActions.js').effectiveActions(q);
      if (acts) for (const a of Object.values(acts)) add(a?.task);
    }
    const m = FILES_QUESTION.exec(String(id ?? '').toLowerCase());
    if (m) add(m[1]);
  } catch {
    // error-ignored: no task id read, so only the question id itself can name it (fails closed)
  }
  return [...out];
}

/**
 * KS-S66 r2 (reviewer-security#1:M1): the marks that end a sentence, and what may stand between them and the space.
 * KS-S70: classes, not lists, since each unlisted mark joined a status sentence to the question after it. ENDS is
 * Unicode's Sentence_Terminal and "…"; AFTER_END is any run with no letter, digit, space or end mark (a bracket, quote,
 * bold mark, emoji). Cutting too often only drops ids from a question (fails closed), so the end of a QUESTION keeps the
 * narrow list CLOSERS. An end mark other than . ! ? ends a sentence with no space after it (as in URL_WORD, ownerLine.js).
 */
const ENDS = String.raw`\p{Sentence_Terminal}…`;
const AFTER_END = String.raw`[^\s\p{L}\p{N}${ENDS}]`;
const CLOSERS = String.raw`)\]}>"'“”‘’«»‹›）］｝」』】》〉*_~` + '`';
const SENTENCE_SPLIT = new RegExp(`(?<=[${ENDS}]${AFTER_END}*)\\s+|(?<=(?![.!?])[${ENDS}])|\\r?\\n+`, 'u');
const ENDS_SENTENCE = new RegExp(`[${ENDS}]${AFTER_END}*$`, 'u');
const ENDS_QUESTION = new RegExp(`\\?[${CLOSERS}]*$`);
const CLOSED_END = new RegExp(`[${ENDS}]${AFTER_END}+(?=\\s|$)`, 'gu');

/**
 * Review 18.12 H2, fix round 1: the question sentences of the orchestrator's text, joined: its own words (ownWords:
 * code, quotes and quoted lines dropped), URLs taken out (a "?" in a query string is no question), cut into sentences at
 * an end mark (ENDS, AFTER_END) followed by a space or the end, after an end mark of another script and at line breaks; only
 * those that end in "?" (closing marks after it allowed) are kept. "" when there is none. A dotted id (T-5.fixcap2) is
 * not cut: its dot has no space after it.
 */
function askedQuestions(text) {
  // ownWords drops quotes and code with the end mark inside them ('Q-3 says "done." Go on?'), so that end is kept after them.
  const kept = String(text ?? '').replace(CLOSED_END, (m) => (/["”`]/.test(m) ? `${m} .` : m));
  // A URL that ends in an end mark ends its sentence there ("see https://x.example. Go on?" is two), but never as a question.
  const own = ownWords(kept).replace(URL_WORD, (url) => (ENDS_SENTENCE.test(url) ? ' . ' : ' '));
  return own
    .split(SENTENCE_SPLIT)
    .filter((s) => ENDS_QUESTION.test(s.trim()))
    .join(' \n ');
}

/**
 * OWNER-LATE-Q-1: true when the owner line's own words, or the orchestrator's question it answers (line.asked), name
 * the question id or one of its task ids as a whole word (lineTokens: "T-1" never names T-10). Never throws.
 * Review 18.12 H2: the asked text counts only as a question to the owner, narrower than asksQuestion (ownerLine.js),
 * which finds that text: only its question sentences (askedQuestions) name an id here. A status line that only
 * mentions an id ("T-7 merged; Q-3 next.") or an id shown in quotes or code no longer exempts a later question.
 * Fix round 1 (reviewer-security M1): only the sentences that end in "?" count (askedQuestions), so a status sentence
 * beside a question ("Q-3 next. Go on?") names nothing, and a "?" in a URL ends no sentence.
 * OWNER-LINE-PLAIN-1 r1: with the call, another dotted question id (X-1.write) names neither X-1.read nor the task X-1.
 */
function lateNamed(line, id, q, call = null) {
  try {
    const tokens = new Set();
    // SHORT-YES-ANY-1 (FR-178): a hand-back or a notification after the question clears line.asked, never loose.asked.
    const asked = [line?.asked, line?.loose?.asked].map((t) => (typeof t === 'string' ? askedQuestions(t) : ''));
    const lid = String(id ?? '').toLowerCase();
    const tasks = questionTaskIds(lid, q);
    for (const text of [line?.text, ...asked]) if (typeof text === 'string') for (const t of lineTokens(text, call, [lid, ...tasks])) tokens.add(t);
    if (lid && namesId(tokens, lid)) return true;
    return tasks.some((t) => tokens.has(t));
  } catch {
    return false; // error-ignored: not named, so the question stays late (fails closed)
  }
}

/**
 * OWNER-SPENT-DECIDE-1 (owner rule via the orchestrator 18.12): the ids of the questions this answer call answers that
 * were registered after the owner line (question added_at later than line.at): one line answers only what was asked
 * before it. [] when the line or a question has no time. Never throws.
 * OWNER-LATE-Q-1 (FR-116 class): a question registered after the line is still answered by it when the line, or the
 * orchestrator's question it answers (line.asked), names the question id or its task id literally (lateNamed); a later
 * question nobody named stays late (fails closed).
 */
function lateQuestions(call, line, questionOf = null, decideList = null) {
  try {
    if (!line || !Number.isFinite(line.at) || typeof questionOf !== 'function') return [];
    const late = [];
    for (const id of answerIds(call, decideList) ?? []) {
      const q = questionOf(id);
      const at = Date.parse(String(q?.added_at ?? ''));
      if (Number.isFinite(at) && at > line.at && !lateNamed(line, id, q, call)) late.push(id.toUpperCase());
    }
    return late;
  } catch {
    return []; // error-ignored: no time read; the call is judged as before
  }
}

/**
 * OWNER-SPENT-DECIDE-1: the spend keys of one owner call on one owner line. A FILE GRANT answer (resolve or decide over a
 * question that grants protected files, ANSWER_IDS) spends the line once per question id, whatever call answers it:
 * one line can answer A and B through two calls, never the same id twice. Any other call keeps the key given. Never throws.
 */
function spendKeys(call, lineKey, key) {
  const ids = call && ANSWER_IDS.get(call);
  return ids && ids.length && lineKey ? [...new Set(ids)].sort().map((id) => `${lineKey}\u0000grant\u0000${id}`) : [key];
}

/**
 * OWNER-SPENT-DECIDE-1: spends every key, true when all passed. FIX-APPROVAL-LOCKOUT-1 (M11): with ownerSpend.all
 * (spend.js ownerAnswerOptions) a call's keys are spent all or none under one lock, so a call refused on one key burns
 * none of the others; without it (or for one key) key by key (spendOnce), stopping at the first that gives no pass.
 */
function spendAll(ownerSpend, keys, spent, receipt = null) {
  // DECIDE-ZERO-REFUND-2: a call with a receipt (decide) spends through ownerSpend.all even for one key, so the spend
  // writes the call's one-use receipt (spend.js refundReceipt).
  const many = keys.length > 1 || (typeof receipt === 'string' && receipt && keys.length === 1);
  if (many && typeof ownerSpend?.all === 'function' && !keys.some((k) => spent.has(k))) {
    let r;
    try {
      r = typeof receipt === 'string' && receipt ? ownerSpend.all(keys, { receipt }) : ownerSpend.all(keys);
    } catch {
      r = 'the spend record could not be read'; // error-ignored: no pass, and the reason says so
    }
    for (const k of keys) {
      spent.set(k, r === true);
      if (r !== true) spent.set(whyKey(k), typeof r === 'string' && r ? r : 'the spend record gave no pass');
    }
    return r === true;
  }
  return keys.every((k) => spendOnce(ownerSpend, k, spent));
}

/**
 * FIX-APPROVAL-IDS-1 (H10, acceptance 1): the deny for owner answer calls whose question ids the guard cannot read, or
 * that would apply none (answerIds null): such a call never passes on an owner line, and no dialog is raised. Never throws.
 */
function ownerLineIdsDeny(calls) {
  const shown = [...new Set((calls ?? []).map((c) => String(c?.name ?? 'decide')))].join(', ') || 'decide';
  // refusal: owner-line-one-pass
  return {
    decision: 'deny',
    rule: 'owner-line-one-pass',
    reason:
      `OWNER LINE: the guard cannot read which questions this ${shown} answers (a list number with no list printed or out of range, ` +
      'nothing left after "except", or ids known only at run time), so the owner line cannot pass it; the call did not run and no dialog was raised. ' +
      `Run ${NAMES.CLI_NAME} decide to print the list, then answer with literal ids: --ids "Q-1,Q-2".`,
  };
}

/** OWNER-SPENT-DECIDE-1: SPENT when an earlier call of the same command took a key, else the first spendWhy. */
function keysSpentWhy(spent, used, keys) {
  if (keys.some((k) => used.has(k))) return SPENT;
  for (const k of keys) {
    const why = spendWhy(spent, k);
    if (why) return why;
  }
  return null;
}

/**
 * OWNER-SPENT-DECIDE-1 (H4W): true when a FILE GRANT decide named its questions with decide's own words ("all", "1-5"):
 * such a call that the line or reading does not mark is denied with the ids and files to name (wordGrantDeny), never
 * the dialog (the owner's H4W choice: no new dialog). Never throws.
 */
function wordGrant(call) {
  try {
    return ANSWER_IDS.has(call) && String(call?.name ?? '') === 'decide' && callIds(call, { decideWords: true }).idsWords.length > 0;
  } catch {
    return false; // error-ignored: judged as a literal-id grant, which keeps its dialog
  }
}

/** OWNER-SPENT-DECIDE-1 (H4W): the deny for a word-id FILE GRANT decide whose line or reading names not every id and file. */
function wordGrantDeny(call, files) {
  const ids = (ANSWER_IDS.get(call) ?? []).map((id) => String(id).toUpperCase());
  const shown = ids.length ? ids.join(', ') : '<the ids>';
  // refusal: owner-line-one-pass
  return {
    decision: 'deny',
    rule: 'owner-line-one-pass',
    reason:
      `OWNER LINE: this decide grants protected files through ${shown}, and neither the owner line nor --reading names each of those ids and ${files.join(', ')}; ` +
      `the call did not run and no dialog was raised. Run it once with --ids "${shown.replace(/, /g, ',')}" and a --reading that names each id and each protected file.`,
  };
}

/**
 * OWNER-SPENT-DECIDE-1: the deny for owner answer calls whose owner line is older than a question they answer
 * (lateQuestions). No dialog; the call does not run. entries: [{ call, late }]. Never throws.
 */
function ownerLineLateDeny(entries) {
  const late = [...new Set((entries ?? []).flatMap((e) => e?.late ?? []))];
  const shown = late.length ? late.join(', ') : 'the question';
  // refusal: owner-line-one-pass
  return {
    decision: 'deny',
    rule: 'owner-line-one-pass',
    reason:
      `OWNER LINE: ${shown} was asked after this owner line, and neither the line nor the question it answers names it or its task, so the line cannot answer it; the call did not run and no dialog was raised. ` +
      `Ask the owner in chat about ${shown}, then run its answer once on their new line. Answers to questions asked before the line still run on it.`,
  };
}

/**
 * LOCK-GUARD-1 r4 (security M2): the protected files a `resolve <id> --choice` (HIGH-2138-1 H4: or a
 * `decide --apply-recommended --ids <ids>`) grants as the owner through its question's
 * action (a FILE GRANT question, lib/questionActions.js; cli/owner.mjs applyChoiceAction), or [] when none. Every
 * option's action counts (the CLI reads the pick; fail closed). questionOf(id): the question record from the queue, or
 * null (ownerAnswerOptions reads queue.json). Never throws.
 */
function questionGrantFiles(call, protectedPaths = [], questionOf = null, decideList = null) {
  try {
    const name = String(call?.name ?? '');
    if (typeof questionOf !== 'function') return [];
    const args = splitSaid((call?.args ?? []).map(String)).args.map(String);
    // HIGH-2138-1 H4 (owner 18.12 "Guard decide like resolve"): decide --apply-recommended runs `resolve <id> --choice`
    // for each id (cli/decide.mjs applyRecommended), so the questions its --ids name are judged the same way.
    // OWNER-SPENT-DECIDE-1 (H4W): decide's own words ("all", "1-5") are mapped through its last list (answerIds).
    if (name === 'resolve' && !args.some((x) => flagName(x) === '--choice')) return [];
    const ids = answerIds(call, decideList) ?? []; // null: findings.js denies the call on its own (unread ids)
    const files = [];
    for (const id of ids) {
      const q = questionOf(id);
      // RESOLVE-GRANT-APPLY-1: a grant registered without --action counts by the action its text names (resolve applies it).
      const all = require('../questionActions.js').effectiveActions(q);
      const acts = all ? Object.values(all) : [];
      for (const act of acts)
        for (const f of Array.isArray(act?.addFiles) ? act.addFiles : [])
          if (editGrantsProtected(['--add-files', String(f)], protectedPaths)) files.push(String(f));
    }
    if (files.length) {
      QUESTION_GRANTS.add(call);
      ANSWER_IDS.set(call, ids);
    }
    return [...new Set(files)];
  } catch {
    return []; // error-ignored: no question read; cli/owner.mjs applies no action it cannot read either
  }
}

/**
 * LOCK-GUARD-1 r4 (security M2): the same mark as a protected edit --add-files grant: the owner's line (or the reading)
 * names the question id and every protected file the action grants (by path or file name). Never throws.
 */
function questionGrantMarked(call, files, lineText) {
  try {
    const reading = readingOf(call) ?? '';
    // OWNER-SPENT-DECIDE-1 (H4W): a decide's word ids count as the questions they map to (answerIds).
    const mapped = ANSWER_IDS.get(call);
    const c = mapped ? { ids: mapped, unreadable: false } : callIds(call);
    const ids = new Set([...lineTokens(lineText, call, c.ids), ...lineTokens(reading, call, c.ids)]);
    if (c.unreadable || !c.ids.length || !c.ids.every((id) => namesId(ids, id))) return false;
    const fold = (p) => String(p).trim().replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
    const words = new Set([...lineFileWords(fold(`${lineText ?? ''} ${reading}`))].map(fold));
    return files.every((f) => words.has(fold(f)) || words.has(fold(f).split('/').pop()));
  } catch {
    return false; // error-ignored: the grant keeps its dialog
  }
}

/**
 * OWNER-LINE-3: true when this call is an owner call the line can pass: every condition of recordedOwnerAnswer except
 * the line itself (an owner-answer command, every --by exactly owner, no ask-<n>, no bulk decide, no protected-file
 * grant, and a readable --owner-said value that is no run-time word). Only such a call gets the stale-line deny; any
 * other keeps its dialog. grantDialog false (GRANT-DIALOG-OPT-1, approvals.protectedGrantDialog off): a protected-file
 * grant counts too, unless its files are known only at run time (grantUnreadable).
 */
function lineOwnerCall(call, o, protectedPaths = [], grantDialog = true) {
  const name = String(call.name ?? '');
  if (!OWNER_ANSWER_COMMANDS.has(name)) return false;
  const args = (call.args ?? []).map(String);
  // PHONE-PATH-1: a decide --apply file bound by --digest (applyFileIds) is a line owner call; any other bulk decide is not.
  if (name === 'decide' && bulkDecideBlocked(args) && !applyFileIds(call)) return false;
  const plainArgs = splitSaid(args).args.map(String);
  if (grantDialog ? grantsProtected(name, plainArgs, protectedPaths) : grantUnreadable(name, plainArgs, protectedPaths)) return false;
  // PUSH-FRICTION-1 (P1-2): decide --apply-recommended --ids <list> with no --by counts as --by owner.
  const recommended = recommendedOwnerCall(call, o);
  const by = recommended ? ['owner'] : byValues(args);
  const byOwner = (o.rule === 'override-by-owner' || recommended) && by.includes('owner') && by.every((v) => v === 'owner');
  // OWNER-GUARD-NODIALOG-1: a merge --allow-guard / --allow-unreviewed is an owner call the line can pass too.
  if (!byOwner && !flagOwnerCall(call, o)) return false;
  if (args.some((x) => ASK_ID.test(x))) return false;
  for (let i = 0; i < args.length; i += 1) {
    const x = args[i];
    const v = x === OWNER_SAID_FLAG ? args[i + 1] : x.startsWith(`${OWNER_SAID_FLAG}=`) ? x.slice(OWNER_SAID_FLAG.length + 1) : null;
    if (v != null && builtIn(call, v)) return false;
  }
  // OWNER-LINE-LLM-1: a --reading known only at run time keeps the dialog too.
  const { reading } = splitSaid(args);
  if (reading != null && builtIn(call, reading)) return false;
  // ids the guard cannot read keep the dialog. OWNER-LINE-LLM-1 (H1, FR-136): decide's --ids words that are no ids
  // ("1-5,7", "all", "all except 2": decide's own pickIds reads them) make the call a line owner call: with --reading
  // it passes, without it the deny names --reading (lineNamesCall keeps the strict reading, so no command word passes it).
  if (callIds(call, { decideWords: true }).unreadable) return false;
  return splitSaid(args).raw != null;
}

/**
 * PHONE-PATH-1: true when this owner call has a chat path: with a readable --owner-said it would be a line owner call
 * (lineOwnerCall, a readable protected grant included), so the owner's next chat line can pass it. Never throws.
 */
function chatCall(call, o, protectedPaths = []) {
  try {
    const args = splitSaid((call?.args ?? []).map(String)).args.map(String);
    return lineOwnerCall({ ...call, args: [...args, OWNER_SAID_FLAG, 'chat'] }, o, protectedPaths, false);
  } catch {
    return false; // error-ignored: no chat path named; the reason keeps its other ways out
  }
}

/** OWNER-SPENT-DENY-1: the longest owner line the batched decide in the deny quotes. */
const SPENT_LINE_MAX = 200;

/**
 * OWNER-SPENT-DENY-1 (FR-90, owner 17.12 NO-DIALOG-1): the deny for owner calls whose owner line already gave its one
 * pass (a spent record, or the EEXIST loser of a parallel call) and that would otherwise keep a dialog. It keeps a
 * dialog away from the owner; the call does not run. Question answers (resolve and the other answer commands) get ONE
 * batched decide for every answer of the line; a task grant (edit/add, which decide does not answer) gets a new owner
 * line that names the task and its files. A line whose spend could not be recorded says so (no pass either way).
 * entries: [{ call, why }] (why: SPENT or the reason, spendWhy); line: the owner line ({ text }). Never throws.
 */
function ownerLineSpentDeny(entries, line) {
  const list = (entries ?? []).map((e) => (e && e.call ? e : { call: e, why: SPENT }));
  const idsOf = (calls) => {
    const ids = [];
    try {
      for (const call of calls) {
        const mapped = ANSWER_IDS.get(call); // OWNER-SPENT-DECIDE-1 (H4W): word ids as the questions they map to
        const c = mapped ? { ids: mapped, unreadable: false } : callIds(call);
        if (!c.unreadable) ids.push(...c.ids.map((id) => String(id).toUpperCase()));
      }
    } catch {
      return []; // error-ignored: the reason keeps the placeholder
    }
    return [...new Set(ids)];
  };
  const unrecorded = list.find((e) => e.why !== SPENT);
  const label = { decision: 'deny', rule: 'owner-line-one-pass' }; // refusal: owner-line-one-pass
  if (unrecorded) {
    const why = String(unrecorded.why ?? 'unknown').replace(/\s+/g, ' ').slice(0, 120);
    // refusal: owner-line-one-pass
    return {
      ...label,
      reason:
        `OWNER LINE: the owner line could not be recorded (${why}), so no owner call passes on it; the call did not run and no dialog was raised. ` +
        'Ask the owner in chat, then run the call once on their answer.',
    };
  }
  // HIGH-2138-1 H4: a resolve or decide over a FILE GRANT question spends the line per ids as a task grant does, so a
  // batched decide on the same line is spent too: it gets the new-line pointer.
  const grants = list.filter((e) => ['edit', 'add'].includes(String(e.call?.name ?? '')) || (e.call && QUESTION_GRANTS.has(e.call))).map((e) => e.call);
  // OWNER-GUARD-NODIALOG-1: a merge override flag (decide does not answer it) needs a new owner line, as a grant does.
  const merges = list.filter((e) => String(e.call?.name ?? '') === 'merge').map((e) => e.call);
  const answers = list.filter((e) => !grants.includes(e.call) && !merges.includes(e.call)).map((e) => e.call);
  const said = ownerLineKey(String(line?.text ?? '').replace(/["`$\\]/g, ' ')).slice(0, SPENT_LINE_MAX) || '<the owner line>';
  const parts = ['OWNER LINE: this owner line already gave its one pass to an earlier owner call, so the call did not run and no dialog was raised.'];
  if (answers.length) {
    const ids = idsOf(answers);
    const idList = ids.length ? ids.join(',') : '<nr list or ids>';
    parts.push(
      `Put every answer for this owner line in ONE call: \`${NAMES.CLI_NAME} decide --apply-recommended --ids "${idList}" --by owner --owner-said "${said}"\` ` +
        '(every question id the line answers in the list), or wait for a new owner line. Never run the calls one per id on the same line.',
    );
  }
  if (grants.length) {
    const ids = idsOf(grants);
    parts.push(
      `A file grant passes once per owner line and task: ask the owner in chat for a new line that names ${ids.length ? ids.join(', ') : 'the task'} and each protected file, then run the grant once on that line.`,
    );
  }
  if (merges.length) {
    const ids = idsOf(merges);
    parts.push(
      `A merge override passes once per owner line and task: ask the owner in chat for a new line that names ${ids.length ? ids.join(', ') : 'the task'}, then run the merge once on that line.`,
    );
  }
  return { ...label, reason: parts.join(' ') }; // refusal: owner-line-one-pass
}

/**
 * MERGE-YES-PLAIN-1 (FR-268): did the merge guard stop this very merge before the question the owner's line answers? { open:
 * true }, or { open: false, why } (why: the end of "the question it answers ..."). It needs the task's open merge-guard
 * blocker with the stop the merge recorded in it (cli/tracks.mjs mergeBlock; one set by hand has none), the same commit on
 * the branch now, and a question asked after that stop. taskOf(id): the task in the queue or null; tipOf(id): the short
 * commit of its branch or null. Anything unread is no open stop. Never throws.
 */
function guardStop(call, line, { taskOf = null, tipOf = null } = {}) {
  const c = callIds(call);
  const shown = c.ids.length === 1 ? c.ids[0].toUpperCase() : 'the task';
  const no = (why) => ({ open: false, why: `${why}, and it does not name --allow-guard` });
  const none = `does not count, since no open merge guard stop of ${shown} is known`;
  try {
    const task = c.ids.length === 1 && typeof taskOf === 'function' ? taskOf(c.ids[0]) : null;
    const block = require('../logic/base.js').openBlockOf(task);
    const at = Date.parse(block?.stop?.at ?? '');
    const stopTip = String(block?.stop?.tip ?? '').toLowerCase();
    if (block?.code !== 'merge-guard' || !Number.isFinite(at) || !/^[0-9a-f]{40,64}$/.test(stopTip)) return no(none);
    if (!(line?.at > at) || !(line?.loose?.askedAt > at)) return no(`was asked before the merge guard stopped ${shown}`);
    // tipOf reads the branch named after the task; a task on another branch has no commit it can read.
    const ownBranch = !task.branch || String(task.branch).endsWith(`/${task.id}`);
    const tip = ownBranch && typeof tipOf === 'function' ? String(tipOf(task.id) ?? '').trim().toLowerCase() : '';
    if (!/^[0-9a-f]{7,64}$/.test(tip)) return no(`does not count, since the commit of ${shown} cannot be read`);
    return stopTip.startsWith(tip) ? { open: true } : no(`does not count, since the merge guard stopped an older commit of ${shown}`);
  } catch {
    return no(none); // error-ignored: no stop is known, so the question must name the flag
  }
}

/**
 * OWNER-GUARD-NODIALOG-1 (FR-91, owner 17.12 NO-DIALOG-1): the deny for a merge override flag the owner's line may pass
 * (flagOwnerCall) that has no line to pass on: no --owner-said, no owner line known, a quote that is none of the owner's
 * lines, or a line that does not name the task. The call does not run and no dialog is raised. why: 'missing',
 * 'noline', 'stale', 'unnamed' or 'quotes' (saidNeedsSingleQuotes). line: the owner line a ready --reading quotes
 * (readyFlagStep). lack: what the question of a short yes lacked (assent.js mergeYesLack): said as the reason, and then no
 * --reading is offered, since the question to ask is known. SECRET-YES-1: a merge past a found secret (ownerSaid.js
 * secretCall) has its own question and two more whys: 'alone' (its line or flags) and 'unread'. Never throws.
 */
function ownerFlagLineDeny(call, why, line = null, lack = null) {
  let ids = [];
  try {
    const c = callIds(call);
    ids = c.unreadable ? [] : c.ids.map((id) => String(id).toUpperCase());
  } catch {
    ids = []; // error-ignored: the reason keeps the placeholder
  }
  const shown = ids.length ? ids.join(', ') : 'the task';
  const flags = (call?.args ?? []).map(String).filter((x) => /^--allow-/.test(x)).map((x) => x.split('=')[0]);
  const flag = [...new Set(flags)].join(' ') || 'the override flag';
  if (sendsBranch(call) && flags.includes(SECRET_FLAG)) return secretLineDeny(call, why, ids, flag, lack);
  const other = otherCommands(line?.text, call);
  const what = lack ? `their short yes does not cover it: the question it answers ${lack}` : {
    missing: 'it has no --owner-said',
    noline: 'no owner chat line is known',
    stale: "its --owner-said is not one of the owner's chat lines of the last 30 minutes",
    unnamed: other.length ? `the owner's line that names ${shown} also holds another command word (${other.join(', ')})` : `no owner line of the last 30 minutes names ${shown}`,
    quotes: SINGLE_QUOTES_WHY,
  }[why] ?? 'no owner line passes it';
  const ready = lack || why === 'quotes' ? null : (readyFlagStep(call, line, why !== 'unnamed') ?? besideStep(call, line, why !== 'unnamed'));
  const next =
    why === 'quotes'
      ? `I${SINGLE_QUOTES_FIX.slice(1)}.`
      : `${ready ? `I${ready.slice(1)}. Else ask` : 'Ask'} the owner in chat "Merge ${shown} with ${flag}?" (a plain yes to it is enough, and so is a line that names ${shown}), then run the merge once with --owner-said "<their line, word for word>" ` +
        '(batch several answers into one owner line where you can).' +
        (!ready && !lack && plainWords(line?.text) ? " If the owner's line is a no to this call, do not run it." : '');
  // refusal: owner-flag-line
  return {
    decision: 'deny',
    rule: 'owner-flag-line',
    reason:
      `OWNER LINE: merge ${shown} ${flag} runs only on the owner's word, and ${what}; the call did not run and no dialog was raised. ${next}`,
  };
}

/** SECRET-YES-1: ownerFlagLineDeny for a merge past a found secret: what is missing, and the one question to ask. */
function secretLineDeny(call, why, ids, flag, lack) {
  const id = ids.length === 1 ? ids[0] : '<task id>';
  const [code, ...more] = secretCodes(readingOf(call));
  const what = lack ? `their short yes does not cover it: the question it answers ${lack}` : {
    alone: 'it runs alone on its line, for one task, with --by owner and no other override flag (the yes is kept for that commit, so a second merge can take another flag)',
    nocode: 'its --reading does not name the one code of what the merge found',
    unread: 'the guard cannot read this line: write the merge out in plain words, alone on its line',
    missing: 'it has no --owner-said',
    noline: 'no owner chat line is known',
    stale: "its --owner-said is not the owner's newest chat line",
    quotes: SINGLE_QUOTES_WHY,
  }[why] ?? `the owner's newest chat line is no plain yes to a question that names ${id} and the code of the finding`;
  const next =
    !code || more.length
      ? `First run merge ${id} without the flag: it prints what it found and the code (secret ...) that goes in --reading. Then show the owner that and ask in chat "${secretQuestion(id)}"`
      : why === 'quotes'
        ? `I${SINGLE_QUOTES_FIX.slice(1)}. Else ask the owner in chat "${secretQuestion(id, code)}"`
        : `Show the owner what the merge found and ask in chat "${secretQuestion(id, code)}"`;
  // refusal: owner-flag-line
  return {
    decision: 'deny',
    rule: 'owner-flag-line',
    reason:
      `OWNER LINE: merge ${id} ${flag} sends the branch to GitHub only on the owner's word, and ${what}; the call did not run and no dialog was raised. ` +
      `${next} (a plain yes to it is enough). Then run the merge once with --owner-said "<their line, word for word>". Another answer to that question counts only when --reading quotes all of it, and never with a no or a question in it: "${id}, ${code ?? '<the code>'}: a false alarm because '<their words>'". On a no, do not run it.`,
  };
}

module.exports = {
  saysNo,
  ownerLineSpentDeny,
  ownerLineLateDeny,
  ownerLineIdsDeny,
  ownerFlagLineDeny,
  guardStop,
  answerIds,
  lateQuestions,
  lateNamed,
  askedQuestions,
  questionTaskIds,
  spendKeys,
  spendAll,
  keysSpentWhy,
  decideListAt,
  wordGrant,
  wordGrantDeny,
  spendWhy,
  SPENT,
  bareOwnerLine,
  callKey,
  variantKey,
  ownerLineFrom,
  spendOnce,
  recordedOwnerAnswer,
  sameOwnerLine,
  proposalList,
  yesCoversList,
  quotesPart,
  quoteFolded,
  readyReading,
  readyStep,
  saidNeedsSingleQuotes,
  SINGLE_QUOTES_WHY,
  SINGLE_QUOTES_FIX,
  readingNamesGrant,
  addOnly,
  protectedGrant,
  questionGrantFiles,
  questionGrantMarked,
  lineOwnerCall,
  chatCall,
};
