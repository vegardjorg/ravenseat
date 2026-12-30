// =============================================================
// approval/assent.js: OWNER-YES-1, the approvals.assent row: a loose assent ("yes", "approve both") and the
// question part it answers. Pure.
// Split out of lib/approvalAsk.js (SPLIT-APPROVAL-1), which re-exports the public names; no behaviour change.
// =============================================================
'use strict';

const { ownerLineKey, plainWords, splitSaid, readingOf, SECRET_FLAG, sendsBranch, secretCodes } = require('./ownerSaid.js');
const { valuesOf } = require('./calls.js');
const { idWords, callIds, lineTokens, lineNamesCall, allowFlags, commandWordsBeforeIds, namesId, BARE_ASSENTS, LINE_VERBS, askedIds, ownWords, hasQuestionMark, quotesQuestion, asksCheckOff } = require('./ownerLine.js');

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
/** A mark before a number may take it away ("yes to all - 2"), so what the yes covers is not known. */
const MINUS_NUMBER = /[\p{Pd}−/\\]\s*(?:\d|(?:two|three|four|five)\b)/iu;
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
 * closed), two different counts or MINUS_NUMBER. A digit is a count before "questions" or after "all" or "the"; any other
 * ("yes to 2") gives picks: true, since beside several questions it is the number of one (yesLine reads it).
 */
function looseAssentOf(text) {
  const words = wordsOf(ownerLineKey(text));
  const head = ASSENT_HEADS.find((h) => h.every((w, i) => words[i] === w));
  if (!head || GO_TO.test(text) || MINUS_NUMBER.test(text)) return null;
  let count = null;
  let verb = HEAD_VERBS[head.join(' ')] ?? null;
  let picks = false;
  for (let i = head.length; i < words.length; i += 1) {
    const w = words[i];
    picks ||= /^\d{1,2}$/.test(w) && !/^(?:question|point|item)s?$/.test(words[i + 1] ?? '') && !/^(?:all|the)$/.test(words[i - 1]);
    const n = /^\d{1,2}$/.test(w) ? Number(w) : ASSENT_COUNTS[w];
    if (n != null) {
      if (count != null && count !== n) return null;
      count = n;
    } else if (HEAD_VERBS[w]) {
      if (verb && verb !== HEAD_VERBS[w]) return null;
      verb = HEAD_VERBS[w];
    } else if (!ASSENT_FILLER.has(w) && !ASSENT_HEADS.some((h) => h.length === 1 && h[0] === w)) return null;
  }
  return { count, verb, ...(picks ? { picks } : {}) };
}

/**
 * OWNER-YES-1: the question part of an assistant text: the paragraph with the last question mark (hasQuestionMark: a URL's is none) and the question paragraphs
 * right before it, without quoted or echoed material (ownWords). Context paragraphs above are not asked about. '' when
 * the text asks nothing.
 */
function questionPart(text) {
  const paras = ownWords(text).split(/\n[ \t]*\n/);
  let end = -1;
  for (let i = paras.length - 1; i >= 0; i -= 1) {
    if (hasQuestionMark(paras[i])) {
      end = i;
      break;
    }
  }
  if (end < 0) return '';
  let start = end;
  while (start > 0 && hasQuestionMark(paras[start - 1])) start -= 1;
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
  if (!said || (said.picks && !oneQuestion(asked))) return false;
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

// ---- OWNER-ASK-FIX-1 (owner 26.12): a short yes, English or Norwegian, covers each question just asked once -----------

/** The words that say yes, in plainWords form. */
const YES_WORDS = new Set('yes yep yeah ok okay sure agreed recommended ja jo jepp japp jada greit godkjent godkjenn anbefalt 👍 ✅'.split(' '));
/** Two words that say yes together. */
const YES_PAIRS = new Set(['as recommend', 'as recommended', 'som anbefalt', 'go ahead', 'do it']);
/** Words that say yes only when the whole line is a yes ("go", "approved", "ja gjør det"): elsewhere they start an order. */
const YES_ORDERS = new Set('approve approved go do gjør kjør'.split(' '));
/** Words that may stand beside a yes and change nothing in it. */
const YES_BESIDE = new Set('please thanks thank you takk tusen to on for of the it den them og and all alle alt both begge til på det question questions spørsmål point points punkt 🏻 🏼 🏽 🏾 🏿'.split(' '));
/** Words in a longer line that say no, wait or a condition: then no single line of the message is quoted alone. */
const HOLD_WORDS = new Set(
  (
    'no not dont don cannot cant wont never none nothing without except excluding but unless wait hold stop pause later only just until till if when once after before first then instead ' +
    'nei ikke ikkje inte aldri ingen ingenting uten unntatt unntak bortsett men vent vente stopp senere seinere etterpå bare kun hvis dersom om når etter før først inntil forutsatt såfremt istedenfor heller'
  ).split(' '),
);
/** Command words that stop or put aside work ("ok, cancel it"): beside a yes they hold the message as HOLD_WORDS do. */
const STOP_VERBS = new Set(['hold', 'pause', 'cancel', 'park', 'drop']);
/** "go to question 2", "ok, on to 2" and "go ahead to question 2" move on to it: no yes. "go ahead to both" is one. */
const GO_TO = /\bgo\s+(?:on\s+)?to\b|\b(?:on|go\s+ahead)\s+to\s+(?:the\s+)?(?:question|point|item|spørsmål|punkt|\d)/i;
/** The numbers or ids an answer line starts with ("1:", "2)", "1-3,5", "T-1 og T-2:") and the rest of the line. */
const NUMBERS = String.raw`\d{1,2}(?:\s*[-–]\s*\d{1,2})?(?:\s*(?:,|&|og|and)\s*\d{1,2}(?:\s*[-–]\s*\d{1,2})?)*`;
const NUMBERS_FIRST = new RegExp(String.raw`^\(?(${NUMBERS})[.):]?\s*[-–:,]?\s*(?=\D)(.+)$`, 'i');
/** The numbers it ends with ("yes to 2"). After a dash they may be taken away, and after "all" or "the" they are a count. */
const NUMBERS_LAST = new RegExp(String.raw`^(?!.*\b(?:all|both|the|alle|alt|begge|de)\b)(\D*\p{L}[:,]?)\s+(${NUMBERS})[.!)]*$`, 'iu');
const IDS_FIRST = /^([a-z]\w*(?:-\w+)+(?:\.\w+)*(?:(?:\s*[,&]\s*|\s+(?:og|and)\s+)[a-z]\w*(?:-\w+)+(?:\.\w+)*)*)\s*[-–:,]?\s+(.+)$/i;

/** The non-empty lines of an owner message, trimmed. */
const messageLines = (text) => String(text ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

/**
 * One answer line that says only yes: { nums, ids, both, advised, approves, verbs, said }, or null for any other word. advised: "as
 * recommended"; approves: it says approve; verbs: the command words beside the yes ("yes, merge it"), for yesTo to check; said: its words.
 */
function yesLine(line) {
  if (/["“”«»`<>]/.test(line) || GO_TO.test(line)) return null; // quoted text is not the owner's own yes
  let nums = null;
  let ids = null;
  let rest = line;
  const last = NUMBERS_LAST.exec(line);
  const n = last ? [line, last[2], last[1]] : NUMBERS_FIRST.exec(line);
  const i = n ? null : IDS_FIRST.exec(line);
  if (n) {
    nums = new Set();
    for (const part of n[1].split(/,|&|og|and/i)) {
      const [from, to = from] = part.split(/[-–]/).map((x) => Number(x.trim()));
      if (from < 1 || to < from) return null;
      for (let k = from; k <= to; k += 1) nums.add(k);
    }
    rest = n[2];
  } else if (i) {
    ids = new Set(i[1].split(/\s*[,&]\s*|\s+(?:og|and)\s+/i).map((x) => x.toLowerCase()));
    rest = i[2];
  }
  const words = plainWords(rest).split(' ').filter(Boolean);
  const verbs = [];
  let yes = false;
  for (let k = 0; k < words.length; k += 1) {
    if (YES_PAIRS.has(`${words[k]} ${words[k + 1]}`)) k += 1;
    else if (!YES_WORDS.has(words[k]) && !YES_ORDERS.has(words[k])) {
      if (LINE_VERBS.has(words[k])) verbs.push(words[k]);
      else if (!YES_BESIDE.has(words[k])) return null;
      continue;
    }
    yes = true;
  }
  return yes ? { nums, ids, both: words.includes('both') || words.includes('begge'), advised: words.some((w) => /^(?:recommend|anbefalt)/.test(w)), approves: words.some((w) => HEAD_VERBS[w]), verbs, said: words.join(' ') } : null;
}

/**
 * The lines of a several-line owner message, each an answer of its own that a call may quote, or [] when the message has
 * one line or any line does not start with a yes, asks something, or says no, wait or a condition. So a no anywhere in the
 * message keeps the rule that only the whole message counts.
 */
function answerLines(text) {
  const lines = messageLines(text);
  if (lines.length < 2 || hasQuestionMark(String(text))) return [];
  const answers = lines.every((l) => {
    if (yesLine(l)?.verbs.length === 0) return true;
    // A quoted line is not the owner's own, and a word in another script may be a no this list does not know.
    if (/^[>"“«`]/.test(l) || /[^\p{Script=Latin}\p{N}\p{P}\p{Z}\s$+=👍✅]/u.test(l)) return false;
    const words = plainWords((NUMBERS_FIRST.exec(l) ?? [])[2] ?? l).split(' ').filter(Boolean);
    return (YES_WORDS.has(words[0]) || YES_PAIRS.has(words.slice(0, 2).join(' '))) && !words.some((w) => HOLD_WORDS.has(w) || STOP_VERBS.has(w));
  });
  return answers ? lines : [];
}

/** A path in inline code, kept between two marks: a file named that way is asked about, an id shown that way is not. */
const PATH_CODE = /(?<!`)`([\w./@-]*[./][\w./@-]*)`(?!`)/g;
const MARK = String.fromCharCode(1);
const withPaths = (t) => t.split(MARK).join('');
/** The text without its paths (as: what stands in their place), so an id inside a path (docs/T-2.md) is no id the question names. */
const noPaths = (t, as = ' ') => t.split(MARK).map((x, i) => (i % 2 ? as : x)).join('').replace(/[\w.@-]*\/[\w./@-]*[\w@-]/g, as);
/** The number a list item starts with ("1.", "2)", "- 3:"). */
const NUMBERED = /^[ \t]*(?:[-*#]+[ \t]+)?(\d{1,2})[.):][ \t]+/;

/**
 * The questions an assistant text ends with, each { n, text, upToNext } (upToNext: with what follows it before the next
 * question, where its advice may stand): the last paragraph that asks and those right before it
 * (as questionPart), a numbered list as one question per number, with every numbered question before it back to number 1.
 * Quotes, code blocks and block quotes are no question (ownWords). all: every question in the text, also one before a statement.
 */
function askedItems(text, all = false) {
  // Bold marks go (a glob's "/**" stays): "**1. May T-1 change a.js?**" ends in a question mark.
  const own = ownWords(withPaths(String(text ?? '')).replace(/(?<!\/)\*\*/g, '').replace(PATH_CODE, (_, p) => `${MARK}${p}${MARK}`));
  const items = [];
  own.split(/\n[ \t]*\n/).forEach((para, p) => {
    let cur = null;
    for (const line of para.split('\n')) {
      const m = NUMBERED.exec(line);
      if (m || !cur) items.push((cur = { n: m ? Number(m[1]) : null, text: m ? line.slice(m[0].length) : line, p }));
      else cur.text += `\n${line}`;
    }
  });
  const asks = (x) => hasQuestionMark(x.text);
  const last = items.filter(asks).pop();
  if (!last) return [];
  if (all) return items.filter(asks);
  // An advice belongs to the question it stands after, also in a paragraph of its own: up to the next question.
  let of = null;
  for (const x of items) {
    if (asks(x)) (of = x).upToNext = x.text;
    else if (of) of.upToNext += `\n${x.text}`;
  }
  let first = last.p;
  while (items.some((x) => x.p === first - 1 && asks(x))) first -= 1;
  const out = items.filter((x) => x.p >= first && asks(x));
  let next = out.find((x) => x.n != null)?.n ?? 0;
  for (let i = items.indexOf(out[0]) - 1; i >= 0 && next > 1; i -= 1) {
    if (items[i].n == null) continue;
    if (items[i].n !== next - 1) break;
    next -= 1;
    if (asks(items[i])) out.unshift(items[i]);
  }
  return out;
}

/** The ids a text names as written: T-1, cicd-RV135, KS-S5-REST. "follow-up" is none. */
const idsIn = (text) => (noPaths(text).match(/(?<![\w-])[A-Za-z]\w*(?:-\w+)+/g) ?? []).filter((w) => /\d/.test(w) || w === w.toUpperCase());
/** "not", "or" and the like in a question: a yes then does not say which of its names it is for. */
const UNCLEAR = /\b(?:not|never|without|except|instead|or|ikke|ikkje|aldri|uten|unntatt|istedenfor|eller)\b/i;
/** Command words that make a question one about that step, never about a file grant. */
const OTHER_STEP = /\b(?:merge|receive|park|unpark|cancel|approve|drop|pause)\b/i;
/** An advice in a question, to the end of its line. */
const ADVICE = /\b(?:recommend\w*|rec|anbefal\w*)\b[\s:_]*(?=([^\n]*))/gi;
/**
 * An advice that is a plain yes: "yes", "yes to all" or "to both", then its end or "because" and a reason with no comma.
 * Known limit: the check reads the start of the advice, not every limit written after it ("yes. Only tonight.", or a limit
 * inside the reason).
 */
const PLAIN_YES = /^(?:yes|ja)( (?:to|for|til) (?:all|both|alle|begge))?(?:,? (?:because|fordi) [^,\n]*?)?(?:\.(?=\s|$)|\s*$)/i;
/** The advices of a text. The reply hint ("Reply: som anbefalt / nei") is none. */
const advicesIn = (t) => [...noPaths(t).replace(/\*/g, '').replace(/\b(?:reply|svar)\s*:.*$/gim, '').matchAll(ADVICE)].map((m) => m[1]);
/**
 * Does the advice stop this yes? "As recommended" needs the question's own advice to be a plain yes, or, when it has none,
 * the shared one to be a plain yes to all or both: any other advice does not say what the owner agreed to. In a text with
 * one question every advice is that question's own, also one above it. A plain yes answers the question itself, unless the
 * advice starts with a no.
 */
function adviceStops(item, asked, advised) {
  const own = advicesIn(item.upToNext);
  const advice = own.length ? own : advicesIn(ownWords(asked));
  if (!advised) return advice.some((t) => /^(?:no|not|nei|ikke|wait|vent)\b/i.test(t));
  return !advice.length || !advice.map((t) => PLAIN_YES.exec(t)).every((m) => m && (own.length || m[1] || (oneQuestion(asked) && !quotesQuestion(asked))));
}

/** Words of a choice as findings.js answerShown prints them, lower case. */
const choiceWords = (t) => withPaths(String(t ?? '')).replace(/["`?]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
/** Where a choice is advised ("Rec: 2", "Anbefaler valg 2"), and where a question sentence asks for one ("go with choice 2"). */
const CHOICE_ADVISED = /\b(?:recommend\w*|rec|anbefal\w*)\b[\s:*]*(?:(?:choice|valg)\b[\s:*]*)?/g;
const CHOICE_ASKED = /\b(?:go with|gå for|gå med) (?:choice|valg)\b[\s:*]*|\bwith choice (?=[^']+'$)/gm;
/** Any choice named by its number, a mention too. */
const CHOICE_NUMBER = /\b(?:choice|valg|recommend\w*|rec|anbefal\w*)\b[\s:*]*\d/i;
/**
 * Does the question the owner answered, the one that names the id, ask for the choice a resolve runs? A choice it advises
 * or asks for counts, one it only mentions does not. With none or several asked, only the recorded recommendation passes;
 * with none recorded, a question that names no choice at all ("Give T-12 one more round?", FR-178) keeps its plain yes.
 * The value is read as resolve reads it (pickChoice), and one it does not know holds. question: its record in the queue;
 * without a record nothing is compared.
 */
function choiceAsked(line, call, question) {
  const given = valuesOf(splitSaid((call?.args ?? []).map(String)).args.map(String), '--choice');
  if (!given.length || !question) return true;
  const { pickChoice, isRecommendedChoice } = require('../logic/questions.js');
  const picked = given.length === 1 ? pickChoice(question, given[0]).choice : null;
  if (picked == null) return false;
  const { askedQuestions } = require('./ownerCall.js');
  const ids = callIds(call).ids.map((id) => String(id).toLowerCase());
  const chosen = (rest) => {
    const n = /^(\d+)\b(?!\s*(?:,|\/|-|or\b|eller\b|and\b|og\b)\s*(?:(?:choice|valg)\s*)?\d)/.exec(rest)?.[1];
    const ends = (c) => rest.startsWith(choiceWords(c)) && /^(?:$|[.,;:!')])/.test(rest.slice(choiceWords(c).length));
    return n ? pickChoice(question, n).choice : (question.choices ?? []).find(ends);
  };
  const after = (text, re) => [...text.matchAll(re)].map((m) => chosen(text.slice(m.index + m[0].length)));
  const items = askedItems(line?.loose?.asked ?? line?.asked).filter((x) => ids.some((id) => namesId(lineTokens(noPaths(x.text), call, ids), id)));
  const asked = items.flatMap((x) => [...after(choiceWords(x.upToNext), CHOICE_ADVISED), ...after(choiceWords(askedQuestions(noPaths(x.text))), CHOICE_ASKED)]);
  // A label with a path, an end mark or a quote mark in it is not read whole above, but the call's own is known as printed.
  if (items.some((x) => withoutChoice(x, call).text !== x.text)) asked.push(picked);
  const one = new Set(asked.filter((c) => c != null));
  if (one.size === 1) return one.has(picked);
  if ((question.choices ?? []).some((c) => isRecommendedChoice(question, c))) return isRecommendedChoice(question, picked);
  return !one.size && !items.some((x) => CHOICE_NUMBER.test(x.upToNext));
}
const foldPath = (p) => String(p).trim().replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
/** True when the text names no id but these (their base id counts). */
const onlyIds = (text, ids) => idsIn(text).every((w) => ids.some((id) => id.split('.')[0] === w.toLowerCase()));

/**
 * What a question asks about: { text, ids }: its question sentence when that names an id, else (a bare "OK?" after a
 * statement) all of it, when it names no other id.
 */
function scopeOf(item, ids, call) {
  const { askedQuestions } = require('./ownerCall.js');
  const names = (t) => ids.filter((id) => namesId(lineTokens(t, call, ids), id));
  const sentence = askedQuestions(noPaths(item.text));
  if (idsIn(sentence).length || names(sentence).length) return { text: sentence, ids: names(sentence) };
  const whole = noPaths(item.text);
  return { text: whole, ids: onlyIds(whole, ids) ? names(whole) : [] };
}

/**
 * The files a question names, by path or file name, and the text they were read from (without paths): its question
 * sentence when that names a file, else all of it when it names no other id. As scopeOf reads the ids.
 */
function filesNamed(item, ids) {
  const { askedQuestions } = require('./ownerCall.js');
  const { lineFileWords } = require('./grants.js');
  const read = (t) => ({ text: noPaths(t), files: [...lineFileWords(withPaths(t))].map(foldPath) });
  const sentence = read(askedQuestions(item.text));
  if (sentence.files.some((w) => /\/|\.[a-z]\w*$/.test(w))) return sentence;
  return onlyIds(item.text, ids) ? read(item.text) : { text: '', files: [] };
}

/**
 * The item without the choice the question ends with, when it is the one the call runs ("... with choice Approve?", findings.js
 * shortAsk): choiceAsked checks the choice, and a "not" or a command word in its label is no word of the question.
 */
function withoutChoice(item, call) {
  const given = valuesOf(splitSaid((call?.args ?? []).map(String)).args.map(String), '--choice');
  if (given.length !== 1 || !choiceWords(given[0])) return item;
  const tail = new RegExp(` with choice ${choiceWords(given[0]).replace(/[.*+?^$()[\]{}|\\]/g, '\\$&')}\\?`, 'iu');
  return { ...item, text: item.text.replace(tail, '?'), upToNext: item.upToNext.replace(tail, '?') };
}

/** What a trust-setting call does, in words: its command and every argument but --by. */
function trustWords(call) {
  const args = splitSaid((call?.args ?? []).map(String)).args.map(String);
  return [String(call?.name ?? ''), ...args.filter((x, i) => !/^--by(?:=|$)/.test(x) && args[i - 1] !== '--by')].join(' ');
}

/**
 * The questions of `items` an owner message says yes to, each { item, only, advised, picked } (only: the ids its line gave;
 * picked: by its number), or []. name: the call's command, the only command word that may stand beside a yes. "Approve"
 * beside a question that asks to approve is for that one alone.
 */
function yesTo(text, items, name) {
  const raw = String(text ?? '');
  const lines = messageLines(raw).map(yesLine);
  if (!lines.length || hasQuestionMark(raw) || lines.includes(null)) return [];
  const numbered = items.filter((x) => x.n != null);
  const count = numbered.length || items.length;
  const plain = lines.every((l) => !l.nums && !l.ids);
  if (lines.some((l) => l.verbs.some((w) => w !== name))) return [];
  const asksApprove = (x) => lineTokens(x.text).has('approve');
  const forLine = (l, x) => !l.approves || asksApprove(x) || !items.some(asksApprove);
  const out = [];
  for (const l of lines) {
    if (l.both && count !== 2) return [];
    if (l.nums) {
      for (const n of l.nums) {
        const hit = numbered.filter((x) => x.n === n);
        if (hit.length !== 1) return [];
        if (forLine(l, hit[0])) out.push({ item: hit[0], only: null, advised: l.advised, picked: true, said: l.said });
      }
    } else if (l.ids || lines.length === 1 || (plain && lines.length === count)) out.push(...items.filter((x) => forLine(l, x)).map((item) => ({ item, only: l.ids, advised: l.advised, said: l.said })));
    else return []; // two bare yes lines to three questions: which one has no answer is not known
  }
  return out;
}

/**
 * OWNER-ASK-FIX-1: true when the owner's message is only a yes ("ja", "som anbefalt", "1-3 ja", one yes per line) and the
 * questions it answers (line.loose.asked, else line.asked: the main session's own last question) name what this call does:
 * every id, every file it grants in a question that names one of its ids, and for a call that is no answer and no file
 * grant its command word and each --allow-* flag. ids: the ids the call acts on, lower case; files: every file it grants;
 * trusted: a trust-setting call, whose question sentence must name all of it (trustWords). Any other word in the message,
 * a question or a quote gives false. stopped (MERGE-YES-PLAIN-1): the merge guard stopped this very merge before the
 * question (ownerCall.js guardStop), so a plain question about it needs no flag (plainMerge). Never throws.
 */
function yesCovers(line, call, { ids = [], files = [], trusted = false, stopped = false } = {}) {
  try {
    const asked = line?.loose?.asked ?? line?.asked;
    if (typeof asked !== 'string') return false;
    const name = String(call?.name ?? '').toLowerCase();
    if (trusted && name === 'issues') return yesToCheckOff(line, call, asked);
    if (trusted) {
      const { askedQuestions } = require('./ownerCall.js');
      const words = [...lineTokens(trustWords(call))];
      return yesTo(line.text, askedItems(asked), name).some(({ item, only, advised }) => {
        const text = askedQuestions(noPaths(item.text));
        const tokens = lineTokens(text);
        return !only && !UNCLEAR.test(text) && !adviceStops(item, asked, advised) && words.every((w) => tokens.has(w));
      });
    }
    if (!ids.length) return false;
    if (secretMerge(call)) return yesToFalseAlarm(line, call, ids);
    const args = splitSaid((call?.args ?? []).map(String)).args.map(String);
    const answers = name === 'resolve' || name === 'decide';
    // An edit that does more than give files (a new mission, a class) is named by its command word, as any other step.
    const grantOnly = files.length > 0 && (answers || (name === 'edit' && args.every((x) => !x.startsWith('-') || /^--(?:add-files|files|by)(?:=|$)/.test(x))));
    const hits = [];
    const yes = yesTo(line.text, askedItems(asked).map((x) => withoutChoice(x, call)), name);
    for (const { item, only, advised } of yes) {
      const scope = scopeOf(item, ids, call);
      const named = scope.ids.filter((id) => !only || namesId(only, id));
      if (!named.length) continue;
      // The words that make a question unclear are looked for where the ids and the files were read.
      const from = files.length ? filesNamed(item, ids) : { text: '', files: [] };
      const read = `${scope.text}\n${from.text}`;
      if ((files.length || !answers) && (UNCLEAR.test(read) || adviceStops(item, asked, advised))) continue;
      if (files.length && OTHER_STEP.test(read)) continue;
      if (name === 'merge' && besideFlag(item, call, ids).length) continue;
      hits.push({ named, text: scope.text, files: from.files, item });
    }
    if (!ids.every((id) => hits.some((h) => h.named.includes(id)))) return false;
    if (!files.map(foldPath).every((f) => hits.some((h) => h.files.includes(f) || h.files.includes(f.split('/').pop())))) return false;
    if (grantOnly) return true;
    // Any doubt (a condition, a second question) leaves it to the rules below.
    if (name === 'merge' && ids.length === 1 && hits.some((h) => asksFlagMerge(h.item, call, ids[0])) && !answersSeveral(answeredBy(yes, call, ids), asked)) return true;
    const text = hits.map((h) => h.text).join('\n');
    if (answers) return commandWordsBeforeIds(text, call, ids).every((w) => w === name);
    const tokens = lineTokens(text); // it drops the dashes before a flag
    if (!lineNamesCall(text, call, { question: true })) return false;
    return [name, ...allowFlags(call).map((f) => f.slice(2))].every((w) => tokens.has(w)) || (stopped && plainMerge(yes, asked, call, ids));
  } catch {
    return false; // error-ignored: no pass on the short yes; the call keeps its other ways through
  }
}

// ---- MERGE-YES-PLAIN-1 (FR-268): a plain merge question, with no flag in it, after a merge guard stop -----------------

/** The words that may stand before "merge" in a question that asks to merge. Any other word may make it about something else. */
const MERGE_LEAD = String.raw`(?:(?:shall|should|can|could|may|must|will|do|is|it|i|we|you|want|me|to|ok|okay|fine|so|now|please|still|also|go|ahead|and|skal|kan|bør|må|får|vil|er|det|greit|at|jeg|vi|du|å|nå|da|så|likevel)[,:]? )*`;
const MERGE_MAY = '(?:can|could|may|should|shall|must|kan|skal|bør|må|får)';
const MERGE_FORM = 'merg(?:e[dst]?|es)';
/** A file by its name, or "¤" for one given with its path. */
const MERGE_FILE = String.raw`(?:¤|[\w@-][\w.@-]*\.[a-z]\w*)`;
/**
 * The closed set of endings after the task: nothing, "now", or what the guard stopped on (the count or the file) as raised,
 * higher, accepted or as it is. Any other words may ask for a changed or another merge, so they need the flag. One plain
 * space between words: where ownWords took out a quote or code there are more, and what stood there is not known.
 */
const MERGE_END = [
  '(?: (?:now|nå))?(?: (?:',
  String.raw`with (?:(?:the|its|one|a) )?(?:(?:new |test )*(?:count|number)s?|(?:files? )?${MERGE_FILE}|files?) (?:raised|higher|accepted|as (?:it |they )?(?:is|are))`,
  String.raw`|with (?:(?:the|its|one|a) )?(?:raised|higher|accepted) (?:test )?(?:count|number|file)s?`,
  String.raw`|med (?:tallet|antallet|testtallet|(?:fil(?:a|en|ene) )?${MERGE_FILE}|fil(?:a|en|ene)) (?:hevet|økt|høyere|godtatt|godkjent|akseptert|som (?:det|den|de) er)`,
  '|med (?:(?:det|den|de|et) )?(?:hevet|hevede|økte|høyere|godtatte|godkjente|aksepterte) (?:tall|tallet|antall|antallet|testtallet|fil(?:a|en|ene))',
  String.raw`)(?: (?:from|fra) \d+)?(?: (?:to|til|by|med) \d+)?)?\?$`,
].join('');
/** "§" stands for the task's id; "it" is the task only when its sentence has no id ("merge it into T-1" is another subject). */
const MERGE_ASK = `^(?:${[
  `${MERGE_LEAD}merge (?:(?:task|oppgave) )?(?:§|it|den|det)`,
  `${MERGE_LEAD}${MERGE_MAY} (?:(?:task|oppgave) )?§ (?:(?:now|still|also|nå|også|likevel|be|bli) )*${MERGE_FORM}`,
  `§ ?[:,–—-] ${MERGE_LEAD}(?:merge(?: (?:it|den|det))?|${MERGE_MAY} (?:it|den|det) (?:(?:now|still|nå|likevel|be|bli) )*${MERGE_FORM})`,
].join('|')})`;
const ASKS_MERGE = new RegExp(`${MERGE_ASK}${MERGE_END}`, 'iu');
/** YES-READING-1: the same ways to ask, with an override flag right after them. What follows is the reason, in any words. */
const ASKS_FLAG_MERGE = new RegExp(`${MERGE_ASK}(?: (?:now|nå))? (?:with|med) --allow-`, 'iu');
/** A merge at another time or on a condition, beside HOLD_WORDS: a yes to it is no yes to this merge. */
const MERGE_LATER = new Set('tomorrow tonight next assuming provided whenever morgen kveld neste'.split(' '));
/** Parts of the house format that hold a "no" but set no condition on a yes: the reply hint, and what happens on a no. */
const NO_BRANCH = /\b(?:reply|svar)\s*:\s*(?:yes|ja|as recommended|som anbefalt)\s*(?:\/|or|eller)\s*(?:no|nei)\b\.?[ \t]*$|\b(?:if no|hvis nei)[,:][^.;,\n]*/gim;

/** The question sentences of one item, or all of it when they name no id (as scopeOf reads them). */
function askedText(item, call, ids) {
  const { askedQuestions } = require('./ownerCall.js');
  const sentence = askedQuestions(noPaths(item.text));
  return idsIn(sentence).length || ids.some((id) => namesId(lineTokens(sentence, call, ids), id)) ? sentence : noPaths(item.text);
}

/** The ids the questions name, as written, each once; the call's own in upper case when only its lower case form stands there. */
function askedNames(items, call, ids) {
  const text = items.map((x) => askedText(x, call, ids)).join('\n');
  const names = new Map(idsIn(text).map((w) => [w.toLowerCase(), w]));
  for (const id of ids) if (!names.has(id) && namesId(lineTokens(text, call, ids), id)) names.set(id, id.toUpperCase());
  return names;
}

/** The question sentences of one item. One over two lines is one: askedQuestions alone reads only its last line. */
function sentencesOf(item) {
  const { askedQuestions } = require('./ownerCall.js');
  return askedQuestions(noPaths(item.text, '¤').replace(/(?<![.!?\s])[ \t]*\n\s*/g, ' ')).split('\n').map((s) => s.trim()).filter(Boolean);
}

/** Does the whole text ask one question and no more? */
function oneQuestion(asked) {
  const items = askedItems(asked, true);
  return items.length === 1 && sentencesOf(items[0]).length <= 1;
}

/** Does the yes answer more than one question? With no number or id in it, it answers every question of the text. */
function answersSeveral(answered, asked) {
  const items = answered.every((x) => x.picked || x.only) ? new Set(answered.map((x) => x.item)) : askedItems(asked, true);
  return [...items].flatMap(sentencesOf).length > 1 || [...items].length > 1;
}

/** The task's own id as a whole word, for "§". */
const ownId = (id) => new RegExp(String.raw`(?<![\p{L}\p{N}_-])${id.replace(/[.*+?^$()[\]{}|\\]/g, '\\$&')}(?![\p{L}\p{N}_-])`, 'giu');

/**
 * YES-READING-1 (FR-288): does a sentence of this item ask to merge the task `id` with every --allow-* flag of the call? The
 * flag names the override, so the reason after it may hold any word ("raising the limit"), also one that is a command
 * word elsewhere, and "merged" and "merges" count as "merge" does. A word for a condition, a later time or a no: false.
 */
function asksFlagMerge(item, call, id) {
  const flags = allowFlags(call).map((f) => f.slice(2));
  return flags.length > 0 && !holdsBack(item) &&sentencesOf(item).some((s) => ASKS_FLAG_MERGE.test(s.replace(ownId(id), '§')) && flags.every((f) => lineTokens(s).has(f)));
}

/**
 * Does a word of idsIn read as a task id: its last part has a digit or no lower case letter, and it has an upper case letter
 * or starts as the call's own id does (t-2 beside T-1)? "e2e-file" and "utf-8" do not, nor does a friction id (FR-288).
 */
const readsAsTask = (w, ids) =>
  !/^FR-\d+$/i.test(w) &&
  /-(?:\w*\d\w*|[A-Z_]+)$/.test(w) &&
  (/[A-Z]/.test(w) || ids.some((id) => w.startsWith(id.slice(0, id.indexOf('-') + 1) || '-')));

/** YES-READING-1: the other task ids in an item that names an override flag of the call: a yes to it is for no one task. */
function besideFlag(item, call, ids) {
  const tokens = lineTokens(item.text);
  return allowFlags(call).some((f) => tokens.has(f.slice(2))) ? idsIn(item.text).filter((w) => !onlyIds(w, ids) && readsAsTask(w, ids)) : [];
}

/** Does this item hold a word for a condition, a later time or a no, the house format's own (NO_BRANCH) aside? */
function holdsBack(item) {
  const whole = noPaths(item.upToNext.replace(NO_BRANCH, ' '));
  return /n['’]t\b/i.test(whole) || plainWords(whole).split(' ').some((w) => HOLD_WORDS.has(w) || MERGE_LATER.has(w));
}

/** Does this item ask, in plain words and on no condition, to merge the task `id`, and nothing else? */
function asksToMerge(item, id) {
  if (holdsBack(item)) return false;
  const [text = '', ...more] = sentencesOf(item);
  return !more.length && !UNCLEAR.test(text) && ASKS_MERGE.test(text.replace(ownId(id), '§'));
}

/** The entries of yesTo's list that answer for the call's task: all, but those an id in the owner's line leaves out. */
const answeredBy = (yes, call, ids) => yes.filter(({ item, only }) => !only || [...askedNames([item], call, ids).keys()].some((id) => only.has(id)));

/**
 * What the questions the owner's yes answers (yes: yesTo's list) lack to be a plain question about merging the call's one
 * task, as the end of "the question it answers ...", or null. A yes to more than one question, with or without an id in
 * them, is no plain yes to the merge. A question the yes does not answer is never read.
 */
function plainLack(yes, asked, call, ids) {
  const shown = ids[0].toUpperCase();
  const answered = answeredBy(yes, call, ids);
  const names = askedNames(answered.map((x) => x.item), call, ids);
  if (!names.size) return `does not name ${shown}`;
  for (const w of answered.flatMap(({ item }) => besideFlag(item, call, ids))) if (!names.has(w.toLowerCase())) names.set(w.toLowerCase(), w);
  if (names.size > 1 || !names.has(ids[0])) return `names ${[...names.values()].slice(0, 5).join(' and ')}, not ${shown} alone`;
  const tokens = lineTokens(answered.map((x) => x.item.text).join('\n'));
  const flags = allowFlags(call).filter((f) => !tokens.has(f.slice(2)));
  if (flags.length && (flags.length < allowFlags(call).length || flags.join() !== '--allow-guard' || [...tokens].some((t) => t.startsWith('allow-')))) return `does not name ${flags.join(' and ')}`;
  if (flags.length && answersSeveral(answered, asked)) return 'is more than one question, so the yes must pick one by its number (1 ja) or the question must name --allow-guard';
  if (answered.some(({ item, advised }) => adviceStops(item, asked, advised))) return 'does not count, since its advice is no plain yes';
  if (answered.every(({ item }) => asksToMerge(item, ids[0]))) return null;
  return `does not plainly ask to merge ${shown}${flags.length ? '; one with other words than the count or file raised, higher, accepted or as it is must name --allow-guard' : ''}`;
}

/**
 * MERGE-YES-PLAIN-1: true when the yes answers one question in all, and that one names the call's one task and no other, names
 * no override flag, and asks to merge it. Only for a merge whose one override is --allow-guard, the only one the merge records a stop for.
 */
function plainMerge(yes, asked, call, ids) {
  if (String(call?.name ?? '').toLowerCase() !== 'merge' || ids.length !== 1 || allowFlags(call).join() !== '--allow-guard') return false;
  // Any "allow-" word, dashes or not: plainLack counts the questions only when none of them names the flag.
  return !yes.some(({ item }) => /allow-/i.test(item.text)) && plainLack(yes, asked, call, ids) === null;
}

/**
 * MERGE-YES-PLAIN-1: what the question lacked when the owner's line is a short yes that passes no merge override (plainLack),
 * or null when the line is no yes or its question is not known. stopWhy: what the stop of this merge lacks (ownerCall.js
 * guardStop). short: only a yes of the rigid mode counts (approvals.assent). Never throws.
 */
function mergeYesLack(line, call, { stopWhy = null, short = false } = {}) {
  try {
    const asked = line?.loose?.asked ?? line?.asked;
    if (typeof asked !== 'string' || (short && !BARE_ASSENTS.has(plainWords(line.text)))) return null;
    const yes = yesTo(line.text, askedItems(asked), String(call?.name ?? '').toLowerCase());
    const ids = callIds(call).ids;
    if (!yes.length || ids.length !== 1) return null;
    if (secretMerge(call)) {
      const hits = answeredBy(yes, call, ids);
      if (!hits.length) return null; // a yes for another task: the general text
      if (!codeFits(call, hits.map((x) => x.item.text).join('\n'))) return 'does not name the code in --reading, and no other';
      return hits.every((x) => answersYes(x, asked)) ? `does not ask only if the possible secret in ${ids[0].toUpperCase()} is a false alarm` : 'takes only yes or ja, with no advice against it, or "as recommended" when every advice beside it is a yes';
    }
    const lack = plainLack(yes, asked, call, ids);
    if (lack) return lack;
    const tokens = lineTokens(yes.map((x) => x.item.text).join('\n'));
    return allowFlags(call).every((f) => tokens.has(f.slice(2))) ? null : stopWhy;
  } catch {
    return null; // error-ignored: the refusal keeps its general text
  }
}

// ---- SECRET-YES-1: a yes to "Is the possible secret in T-1 a false alarm?" (merge --allow-secret, pull-request mode) -----

/** A merge past a found secret that sends the branch, with no other override flag (ownerSaid.js secretCall judges the rest). */
const secretMerge = (call) => sendsBranch(call) && String(call?.name ?? '').toLowerCase() === 'merge' && allowFlags(call).join() === SECRET_FLAG;
/**
 * The closed set of questions a plain yes answers; "§" stands for the task's id, "¤" for a path. Any other word may make the
 * question about something else, and then the refusal gives the one to ask.
 */
const ASKS_FALSE_ALARM = new RegExp(
  [
    '^(?:§ ?[:,–—-] )?(?:(?:can you confirm|do you confirm|kan du bekrefte) (?:that |at )?)?(?:(?:is|are|er) )?',
    '(?:it|this|that|den|det|dette|(?:(?:the|this|that|these|den|det|de|denne|dette|disse) )?(?:(?:possible|suspected|reported|flagged|mulige) )?',
    '(?:secret|key|token|password|credential|finding|hit|hemmelighet(?:en|ene)?|nøkkel(?:en)?|nøklene|passord(?:et)?|token(?:et)?|funn(?:et|ene)?)s?)',
    String.raw`(?:,? (?:\(?secret [0-9a-f]{12}\)?|(?:(?:found|funnet) )?(?:in|on|for|of|i|på) (?:(?:task|oppgave) )?(?:§|${MERGE_FILE}(?::\d+)?)))*`,
    String.raw`(?: (?:is|are|er))? (?:(?:a|an|en|et) )?(?:false (?:alarm|positive)s?|falske? (?:alarm(?:er)?|positiv))\?$`,
  ].join(''),
  'iu',
);

/** Does the text name the one code in the call's --reading, and no other? */
const codeFits = (call, text) => secretCodes(text).length === 1 && secretCodes(text)[0] === secretCodes(readingOf(call)).join();

/** The text for advicesIn without its reply hint, so that neither the hint nor italics hide an advice beside them. */
const bareAdvice = (t) => t.replace(/[*_]/g, '').replace(NO_BRANCH, ' ').replace(/\b(?:reply|svar)\s*:/gi, ' ');
/**
 * Are the owner's words a plain yes to the question? "Ok" and "do it" may accept another proposal, so they never are. "As
 * recommended" is when every advice in the text, a quoted one too, starts with a yes.
 */
function answersYes({ item, said: words }, asked) {
  const said = words.replace(/ (?:please|thanks|thank you|(?:tusen )?takk)(?= |$)/g, '');
  if (/^(?:yes|ja)(?: (?:to|til))?$/.test(said)) return !adviceStops({ upToNext: bareAdvice(item.upToNext) }, bareAdvice(asked), false);
  const advice = advicesIn(bareAdvice(asked));
  return /^(?:(?:yes|ja) )?(?:as recommended|som anbefalt)$/.test(said) && advice.length > 0 && advice.every((t) => /^(?:yes|ja)\b/i.test(t));
}

/**
 * Is the owner's line a plain yes to one question, if the possible secret in this task, and in no other, is a false alarm? The
 * question sentence holds both the id and the finding's code, so a yes covers one commit and the findings shown (secretScan.js holdCode).
 */
function yesToFalseAlarm(line, call, ids) {
  const asked = line?.loose?.asked ?? line?.asked;
  const [hit, ...more] = answeredBy(yesTo(line.text, askedItems(asked), 'merge'), call, ids);
  if (ids.length !== 1 || !hit || more.length || answersSeveral([hit], asked) || !answersYes(hit, asked)) return false;
  const [text = ''] = sentencesOf(hit.item);
  const own = text.replace(ownId(ids[0]), '§');
  return [...askedNames([hit.item], call, ids).keys()].join() === ids[0] && codeFits(call, text) && own !== text && ASKS_FALSE_ALARM.test(own);
}

/** Is the owner's line a plain yes to one question, if the security check of the source in this `issues` call is to be off? */
function yesToCheckOff(line, call, asked) {
  const [hit, ...more] = yesTo(line.text, askedItems(asked), 'issues');
  if (!hit || hit.only || more.length || answersSeveral([hit], asked) || !answersYes(hit, asked)) return false;
  return asksCheckOff(sentencesOf(hit.item)[0], call, true);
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
  answerLines,
  askedItems,
  yesCovers,
  mergeYesLack,
  choiceAsked,
  trustWords,
  lineMode,
};
