// =============================================================
// ownerOverride.js: one word from the owner (approvals.overrideWord) lets the newest held step through, once. The word is
// no secret: it stops mistakes and injected text, not someone who controls the PC. Both guards call judge() with an "ask"
// that lib/noDialog.js held() is about to turn into a deny, so a deny never comes here.
// The word counts only as the owner's newest own message (approval/transcript.js) and is used up through the owner line
// spend (approval/spend.js). Anything missing, broken or unknown leaves the step held.
// Limit: text the owner pastes without a frame cannot be told from typed text; it counts only when it starts with the word.
// Tests: tests/orchestrator/lib/__tests__/ownerOverride.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const KEY = 'approvals.overrideWord';
const DEFAULT_WORD = 'override';
/** How long a hold can be opened, and how long the word counts. */
const WINDOW_MS = 30 * 60 * 1000;
/** A record older than this is removed when a new one is written. */
const SWEEP_MS = 24 * 60 * 60 * 1000;
const RECORD_NAME = /^held-[0-9a-f]{40}\.json$/;
/** The held step's text in the record is for a person who looks there; the hash decides. */
const SHOWN_MAX = 160;

/** Words people write as an ordinary answer or order: as the override word, one of them would open a step by accident. */
const COMMON = new Set(
  (
    'yes yep yeah yup sure okay fine good great nice right correct agreed agree approve approved accept accepted confirm confirmed recommended thanks thank please continue proceed start run push merge release deploy publish stop wait hold cancel pause later not nope never none the and but what why how when who ' +
    'jepp japp jada joda greit fint bra riktig godkjent godkjenn anbefalt takk gjør kjør fortsett start vent stopp avbryt senere ikke nei aldri hva hvorfor hvordan når hvem dette det ' +
    'nej tack inte ikkje nein bitte danke weiter nicht oui non merci gracias vale true false null undefined'
  ).split(' '),
);
/** What an IDE puts before the owner's text (the open file, the selection), up to the last close tag, so no text inside it counts. */
const IDE_BLOCKS = /^\s*<(?:ide_opened_file|ide_selection)>[\s\S]*<\/(?:ide_opened_file|ide_selection)>/;

/** One spelling for a comparison: any case, any language. */
const fold = (s) => String(s).normalize('NFKC').toUpperCase().toLowerCase().normalize('NFKC');
const hash = (s) => require('node:crypto').createHash('sha256').update(String(s)).digest('hex').slice(0, 40);
const isText = (v) => typeof v === 'string' && v !== '';

/** Why `value` cannot be the override word, or null when it can. */
function wordError(value) {
  const s = String(value ?? '').normalize('NFC');
  const n = [...s].length;
  if (n < 3 || n > 30 || !/^[\p{L}\p{N}][\p{L}\p{N}\p{M}]*$/u.test(s))
    return `${KEY} takes one word of 3 to 30 letters or digits, or none to turn it off.`;
  if (COMMON.has(fold(s))) return `${KEY}: "${s}" is a word people often answer with, so it could let a step through by accident. Pick another word.`;
  return null;
}

/**
 * The word in force, or null when it is off. A word in the file that is not allowed is off, and so is a config that
 * cannot be read: the owner's word is not known then.
 */
function wordOf(cfg) {
  if (!cfg || cfg.configError) return null;
  const v = cfg.approvals?.overrideWord;
  if (v === undefined) return DEFAULT_WORD;
  return typeof v === 'string' && wordError(v) === null ? v.normalize('NFC') : null;
}

/** A message's text without what an IDE put before it. */
const typedText = (text) => text.replace(IDE_BLOCKS, '').normalize('NFKC').trim();

/** Is `text` the word alone, or the word, then a comma, colon, period or exclamation mark, then more? A text with a question mark never is. */
function saysWord(text, word) {
  if (!isText(text) || !isText(word)) return false;
  const s = typedText(text);
  const [, first] = /^([\p{L}\p{N}\p{M}]+)(?:\s*[,:.!]+(?:\s|$)|$)/u.exec(s) ?? [];
  return !!first && fold(first) === fold(word) && !/[?؟]/.test(s);
}

/** Is `text` the word and nothing more? Case, spaces and the end punctuation saysWord takes do not matter. */
const isWordAlone = (text, word) => saysWord(text, word) && /^[\p{L}\p{N}\p{M}]+[\s,:.!]*$/u.test(typedText(text));

/** JSON with sorted keys, so the same input always gives the same text. */
function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}

/**
 * The call a hold is about, from the hook's payload, or null when it cannot be told: the tool, a hash of its whole input
 * (a shell call's description, timeout and background choice may differ), the folder and the session.
 */
function callOf(p) {
  const input = p?.tool?.input;
  if (!isText(p?.tool?.name) || !isText(p?.session) || !isText(p?.cwd) || !input || typeof input !== 'object') return null;
  const shell = isText(input.command);
  const what = { ...input };
  if (shell) for (const k of ['description', 'timeout', 'run_in_background']) delete what[k];
  const shown = shell ? input.command : (input.file_path ?? input.notebook_path ?? '');
  return { tool: p.tool.name, hash: hash(stable(what)), cwd: path.resolve(p.cwd), session: p.session, shown: String(shown) };
}

/** The main session in the main checkout: never a subagent, a session started as an agent type, or one in a linked worktree (a track). */
function isMainSession(p) {
  if (isText(p?.agent?.id) || isText(p?.agent?.type)) return false;
  const PR = require('./projectRoot.js');
  const tree = PR.gitTree(p.cwd);
  return !tree || PR.samePath(tree.top, tree.main);
}

/** Can the word open this ask at all? time-budget never: the checks did not finish, so nobody knows what is held. */
function canUse(p, { cfg, rule, env = process.env }) {
  return wordOf(cfg) !== null && isText(rule) && rule !== 'time-budget' && isText(p?.transcript) && !require('./noDialog.js').dialogOn(cfg, env) && isMainSession(p);
}

const recordDir = (folder) => path.join(folder, require('./approval/spend.js').SPENT_DIR);
const recordFile = (folder, session) => path.join(recordDir(folder), `held-${hash(session)}.json`);
const holdKey = (rec) => `held-step\0${rec.id}`;
const PUSH_RULE = /push/;
/**
 * The rule may change between two push holds (the word "push" no longer the newest line), but never to push-verdict: the
 * owner has not seen that push-check blocks the push. Any other new reason is a new hold.
 */
const sameRule = (held, now) => held === now || (now !== 'push-verdict' && PUSH_RULE.test(held) && PUSH_RULE.test(now));
const sameInput = (rec, call) => ['session', 'tool', 'hash', 'cwd'].every((k) => rec[k] === call[k]);
const sameCall = (rec, call, rule) => sameInput(rec, call) && rec.state === call.state && sameRule(rec.rule, rule);
/** Has no word opened this hold yet? */
const isUnused = (folder, rec) => require('./approval/spend.js').ownerLineUnspent(folder, holdKey(rec), { atOf: () => rec.at });

/** The session's held step, or null when there is none, it is broken, or its time is over or not known. */
function readRecord(folder, session, now) {
  let rec;
  try {
    rec = require('./stateFile.js').parseJson(fs.readFileSync(recordFile(folder, session), 'utf8'));
  } catch {
    return null; // error-ignored: no record that can be read, so nothing opens
  }
  if (!rec || !['id', 'session', 'tool', 'hash', 'cwd', 'rule'].every((k) => isText(rec[k]))) return null;
  return Number.isFinite(rec.at) && rec.at <= now && now - rec.at <= WINDOW_MS ? rec : null;
}

/**
 * Notes the held step as the session's newest; false when it could not be written. The same call held again keeps its
 * record until it is used, so a retry before the owner's word has arrived does not make that word too old.
 */
function remember(folder, call, { rule, now }) {
  const old = readRecord(folder, call.session, now);
  if (old && sameCall(old, call, rule) && isUnused(folder, old)) return true;
  const { shown, ...rest } = call;
  const text = require('./askBundle.js').redact(shown).text.replace(/\s+/g, ' ').slice(0, SHOWN_MAX);
  require('./store/fileBackend.js').writeText(recordFile(folder, call.session), JSON.stringify({ id: require('node:crypto').randomUUID(), ...rest, rule, at: now, shown: text }));
  sweep(folder, now);
  return true;
}

/** Removes old records of other sessions. */
function sweep(folder, now) {
  try {
    for (const name of fs.readdirSync(recordDir(folder)).filter((n) => RECORD_NAME.test(n))) {
      const file = path.join(recordDir(folder), name);
      if (now - fs.statSync(file).mtimeMs > SWEEP_MS) fs.unlinkSync(file);
    }
  } catch {
    // error-ignored: an old record opens nothing (readRecord checks its time)
  }
}

/** The owner's newest message when it is the word, said after this hold and in time; else null. */
function wordAfter(rec, { word, transcript, now }) {
  const line = require('./approval/transcript.js').ownerAnswerOfTranscript(transcript);
  if (!line || !isText(line.key) || !Number.isFinite(line.at)) return null;
  return line.at > rec.at && line.at <= now && now - line.at <= WINDOW_MS && saysWord(line.text, word) ? line : null;
}

/**
 * Does the owner's newest message open exactly this call? True uses up the message and the hold in one step, all or
 * none, so one word opens one call and of two hooks at once only one gets true.
 */
function open(folder, call, { rule, word, transcript, now, spend }) {
  const rec = readRecord(folder, call.session, now);
  const line = rec && sameCall(rec, call, rule) ? wordAfter(rec, { word, transcript, now }) : null;
  return line !== null && spend(folder, [`${line.key}\0override`, holdKey(rec)], { atOf: () => line.at, now }) === true;
}

/**
 * Is the owner's newest message the word alone, for an unused hold of this push? For hook-owner-first.mjs, which then does
 * not wait for a reply. Any more text can be a condition, in any language, so the session answers it first. `text`: the
 * waiting message as that hook reads it, with a mark for an image. Nothing is used up or opened: the push guard's judge()
 * still decides, with the rule and the commits, which are not known here. Never throws.
 */
function answersHold(p, { text, cfg, folder, env = process.env, now = Date.now() }) {
  try {
    const call = isWordAlone(text, wordOf(cfg)) && canUse(p, { cfg, rule: 'push', env }) ? callOf(p) : null;
    const rec = call && readRecord(folder, call.session, now);
    return !!rec && sameInput(rec, call) && wordAfter(rec, { word: wordOf(cfg), transcript: p.transcript, now }) !== null && isUnused(folder, rec);
  } catch {
    return false; // error-ignored: the push waits for the reply, as for any message
  }
}

/**
 * What the word does with an "ask" of a guard, right before the hook answers: { opened, word }. opened: let this one
 * call go on. word: the word to name in the held line, null when it could not open this step. Never throws.
 * @param {object} p the hook's payload in the core's names
 * @param {{ cfg: object, rule: string, folder: () => string, state?: () => string|null, env?: object, now?: number, spend?: Function }} o
 *   folder: the data folder; state: what the call acts on beside its text (the commits a push sends), so a hold is for that
 *   only; null when that cannot be told, and then the word does not open the call
 */
function judge(p, { cfg, rule, folder, state = () => '', env = process.env, now = Date.now(), spend = require('./approval/spend.js').spendOwnerLinesWhy }) {
  const none = { opened: false, word: null };
  try {
    const seen = canUse(p, { cfg, rule, env }) ? callOf(p) : null;
    const dir = seen && folder();
    if (!isText(dir)) return none;
    const call = { ...seen, state: state() };
    const known = typeof call.state === 'string'; // when not, it is still noted as the newest, so the word opens no older step
    const word = wordOf(cfg);
    if (known && open(dir, call, { rule, word, transcript: p.transcript, now, spend })) return { opened: true, word };
    return remember(dir, call, { rule, now }) && known ? { opened: false, word } : none;
  } catch {
    return none; // error-ignored: the step stays held with the usual line
  }
}

/** The line of context the session gets with an opened call. */
const openedNote = (rule, word) => `The owner answered "${word}", so this one held step (${rule}) goes through, once. The next held step needs a new answer.`;
/** The rule name of the guard log row for an opened call (lib/guardLog.js keeps 40 characters). */
const logRule = (rule) => `override-${rule}`.slice(0, 40);

module.exports = { KEY, DEFAULT_WORD, WINDOW_MS, wordError, wordOf, saysWord, isWordAlone, callOf, canUse, recordFile, judge, answersHold, openedNote, logRule };
