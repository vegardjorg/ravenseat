// =============================================================
// approval/ownerLine.js: does the owner's line name this call: the ids a call names, the line's tokens, the
// --reading match, the apply-file ids, lineNamesCall and the bare assents. Pure except applyFileIds' file read.
// Split out of lib/approvalAsk.js (SPLIT-APPROVAL-1), which re-exports the public names; no behaviour change.
// =============================================================
'use strict';

const SC = require('../shellCommands.js');
const { flagName, valuesOf, LINE_COMMANDS } = require('./calls.js');
const { ownerLineKey, splitSaid, readingOf } = require('./ownerSaid.js');

/**
 * PHONE-PATH-1: the ids a `decide --apply <file>` call answers (lower case), or null when the call may not pass on the
 * owner line: not exactly one literal --apply file, no --digest, a file that cannot be read or no longer matches the
 * --digest, an entry that is no object or whose id is no id word (a list number), or no entry. The command checks the
 * same --digest before anything runs (cli/decide.mjs), so the ids read here are the ids it applies. `read` (tests): a
 * reader of the file's bytes. Never throws.
 */
function applyFileIds(call, { read = null } = {}) {
  return readApplyFile(call, read).ids ?? null;
}

/**
 * OWNER-LINE-PLAIN-1: applyFileIds with its reason: { ids, entries } (entries: the file's answers, for the note) or
 * { why }, where why is the real cause and one next step for the hold text (findings.js), never that the owner's line
 * lacks ids. Never throws.
 */
function readApplyFile(call, read = null) {
  try {
    if (String(call?.name ?? '') !== 'decide') return { why: 'it is no decide call' };
    const args = splitSaid((call?.args ?? []).map(String)).args.map(String);
    const files = valuesOf(args, '--apply');
    // r7 (security M1): a call that also answers other ids (--apply-recommended, --seen, --ids) gets no file shortcut.
    if (args.some((x) => ['--apply-recommended', '--seen', '--ids'].includes(flagName(x))))
      return { why: 'it answers other ids beside its --apply file: run decide --apply <file> --digest <sha256> alone' };
    if (files.length !== 1 || !files[0].trim() || files[0].startsWith('-') || SC.isBuiltWord(files[0]))
      return { why: 'it has no single literal --apply file: write one path out' };
    const OB = require('../opsBatch.js');
    // PREPUSH-CLEAN-1 (2): Git Bash hands `/c/x` to the CLI as `C:/x` (MSYS path conversion), so the guard reads it so too.
    const file = process.platform === 'win32' ? files[0].replace(/^\/([A-Za-z])(?=\/)/, '$1:') : files[0];
    let bytes;
    try {
      bytes = typeof read === 'function' ? read(file) : require('node:fs').readFileSync(require('node:path').resolve(file));
    } catch {
      return { why: 'its --apply file cannot be read: check the path' };
    }
    const now = OB.shortDigest(bytes);
    const digest = OB.digestArg(args);
    if (digest === undefined) return { why: `its --apply file is not bound to what it holds now: add --digest ${now}` };
    const given = String(digest).trim().toLowerCase();
    if (SC.isBuiltWord(digest) || !/^[0-9a-f]{12,64}$/.test(given)) return { why: `its --digest is not a sha256: add --digest ${now}` };
    if (OB.digestError(given, bytes)) return { why: `its --apply file does not match --digest ${given.slice(0, 12)}: show the owner the changed answers first, then run it with --digest ${now}` };
    const r = OB.boundEntries(bytes, given);
    if (r.error || !Array.isArray(r.entries)) return { why: 'its --apply file is no JSON list of answers: write it again and run it with the new --digest' };
    if (!r.entries.length) return { why: 'its --apply file holds no answers: write the answers in it and run it with the new --digest' };
    const ids = [];
    for (const e of r.entries) {
      const id = e && typeof e === 'object' && typeof e.id === 'string' ? e.id.trim() : '';
      if (!ID_TOKEN.test(id) && !(/[A-Za-z]/.test(id) && queueKnows(call, id)))
        return {
          // r2: only the questions are looked up, so a task id of another shape is never called unknown.
          why: `its --apply file has the id "${ownerLineKey(id || (e?.id ?? '')).slice(0, 60)}", which is no question in the queue, and the guard cannot tell from its shape whether it is a task: correct it if it is wrong, else answer it in a call of its own; then run the file without it with the new --digest`,
        };
      ids.push(id.toLowerCase());
    }
    return { ids: [...new Set(ids)], entries: r.entries };
  } catch {
    return { why: 'its --apply file cannot be read: check the file' }; // error-ignored: an unread file never passes on a line
  }
}

/**
 * OWNER-LINE-PLAIN-1: true when the queue has a question with exactly this id (any case): call.knownId, which
 * findings.js sets from the queue's own records. ID_TOKEN stays narrow (a dotted word without a digit is a file name, not
 * an id), so BOARD-KEY-1.read is an id only because the queue wrote it. No reader: false.
 */
function queueKnows(call, id) {
  try {
    return typeof call?.knownId === 'function' && call.knownId(id) === true;
  } catch {
    return false; // error-ignored: not known, so only the narrow pattern reads it (fails closed)
  }
}

/** OWNER-LINE-PLAIN-1: an id with any dotted part, the only words of a call worth a look in the queue (queueKnows). */
const DOTTED = /^[A-Za-z][A-Za-z0-9_]*(?:-[A-Za-z0-9_]+)*(?:\.[A-Za-z0-9_-]+)+$/;

/**
 * OWNER-LINE-PLAIN-1 r1: is this dotted word an id of its own (idWords then keeps it whole), so X-1.write names neither
 * X-1.read nor X-1? r3: yes when its head is the head of one of ids (the ids the caller looks for), also when the queue
 * no longer holds it (archived, mistyped); else only when a later part could name one of ids and the queue knows the
 * word, so the file names of a long line cost no queue read.
 */
function wholeIds(call, ids) {
  if (typeof call?.knownId !== 'function' || !ids?.length) return null;
  const heads = new Set(ids.map((id) => String(id).toLowerCase().split('.')[0]));
  return (word) => {
    const parts = word.toLowerCase().split('.');
    return heads.has(parts[0]) || (parts.some((p) => heads.has(p)) && queueKnows(call, word));
  };
}

/** OWNER-LINE-PLAIN-1: those of ids that neither the line nor the call's reading names. */
function unnamedIds(call, line, ids) {
  const words = new Set([...lineTokens(line, call, ids), ...lineTokens(readingOf(call) ?? '', call, ids)]);
  return ids.filter((id) => !namesId(words, id));
}

/** OWNER-LINE-PLAIN-1: the ids of a bound file that neither the line nor the reading names (upper case); [] when unread. */
function unnamedFileIds(call, line) {
  return unnamedIds(call, line, applyFileIds(call) ?? []).map((id) => id.toUpperCase());
}

/** PHONE-PATH-1: true when a decide --apply file call is bound (applyFileIds) and the line or the reading names every id. */
function applyFileNamed(call, line, { read = null } = {}) {
  const ids = applyFileIds(call, { read });
  return ids != null && unnamedIds(call, line, ids).length === 0;
}

/**
 * OWNER-LINE-3 r1 (S-M1): an id word (T-1, KS-S5-REST-1, TOKEN-POLL-HINT): a letter first, at least one hyphen.
 * OWNER-LINE-LLM-1 (FR-131): a dotted round suffix with a digit in it (AUD-B3-5.fixcap3, CTX-MAP-LANG-1.plateau1) is
 * part of the id; a file name (my-file.ts) is not. No digit before the required one, or n suffixes cost 2^n (GATE-40).
 */
const ID_TOKEN = /^[A-Za-z][A-Za-z0-9_]*(?:-[A-Za-z0-9_]+)+(?:\.[A-Za-z_]*\d[A-Za-z0-9_]*)*$/;

/**
 * OWNER-LINE-LLM-1 (FR-131): one word cut from a line: a dotted id stays whole, any other dot splits it; edges trimmed.
 * OWNER-LINE-PLAIN-1 r1: whole (wholeIds, or null) also keeps a dotted word the queue knows as an id.
 */
function idWords(word, whole = null) {
  const w = String(word).replace(/^[.-]+|[.-]+$/g, '');
  if (!w) return [];
  if (!w.includes('.') || ID_TOKEN.test(w)) return [w];
  if (typeof whole === 'function' && DOTTED.test(w) && whole(w)) return [w];
  return w
    .split('.')
    .map((x) => x.replace(/^-+|-+$/g, ''))
    .filter(Boolean);
}
/** Flags whose value is free text, never an id the call acts on. */
const FREE_TEXT_FLAGS = new Set([
  '--reason', '--answer', '--note', '--text', '--title', '--detail', '--context', '--message', '--choice',
  '--recommendation', '--if-yes', '--if-no', '--mission', '--remark', '--status', '--mode', // AUD-B3-5 (B15b)
]);

/**
 * HF2-OWNER (B3b): flags whose value is a label (an area, a class, a project, a lens), never a task the call acts on.
 * In these a hyphenated word that does not read as an id (front-end, ci-watch) is no id. Any other flag, and a flag
 * the list does not know, keeps every id-shaped word (fail closed: a boolean flag before a positional id is read as
 * that id's flag here).
 */
const LABEL_FLAGS = new Set([
  '--area', '--category', '--class', '--classes', '--group', '--kind', '--label', '--labels', '--lens', '--module',
  '--phase', '--project', '--projects', '--severity', '--source', '--stage', '--type', '--agent', '--zones',
  '--feature', '--domain',
]);

/** The ids of an add --json value (`id` of the task, a list, or tasks[]), or null when it does not parse. */
function jsonIds(value) {
  try {
    const j = JSON.parse(value);
    const tasks = Array.isArray(j) ? j : j && typeof j === 'object' ? [j, ...(Array.isArray(j.tasks) ? j.tasks : [])] : [];
    const out = [];
    for (const t of tasks) {
      if (t == null || typeof t !== 'object' || t.id == null) continue;
      if (typeof t.id !== 'string' || !ID_TOKEN.test(t.id.trim())) return null;
      out.push(t.id.trim());
    }
    return out;
  } catch {
    return null; // error-ignored: unread ids, so the call keeps its dialog
  }
}

/**
 * OWNER-LINE-3 r1 (S-M1): the ids an owner call acts on (lower case: positional words and flag values that are id words,
 * every --ids piece, the ids of add --json), its other positional words, and unreadable: true when an id is known only
 * at run time, an --ids piece is no id word (a range, `all`) or a --json value does not parse. Never throws.
 */
function callIds(call, { decideWords = false } = {}) {
  try {
    const name = String(call.name ?? '');
    const args = splitSaid((call.args ?? []).map(String)).args.map(String);
    const ids = new Set();
    const words = [];
    const idsWords = []; // OWNER-LINE-LLM-1 r3: decide's own --ids words ("all", "1-5"), for readingCovers
    let unreadable = false;
    let sawPositional = false;
    for (let i = 0; i < args.length; i += 1) {
      const a = args[i];
      let flag = null;
      let val = null;
      if (a.startsWith('--')) {
        const eq = a.indexOf('=');
        if (eq > 0) [flag, val] = [a.slice(0, eq), a.slice(eq + 1)];
        else {
          flag = a;
          const next = args[i + 1];
          if (next != null && !String(next).startsWith('-')) [val, i] = [String(next), i + 1];
        }
      } else if (a.startsWith('-')) continue;
      else val = a;
      if (val == null || FREE_TEXT_FLAGS.has(flag) || flag === '--by' || flag === '--set-by') continue;
      if (SC.isBuiltWord(val)) {
        unreadable = true;
        continue;
      }
      // FIXUSER-1: plan's subcommand (the first positional word, lower case letters only: prioritize-many) is the
      // command's own word, never an id (plan ids are PL-3, P-1); the line names it as a word.
      if (!flag && name === 'plan' && !sawPositional && /^[a-z]+(?:-[a-z]+)+$/.test(val)) {
        sawPositional = true;
        words.push(val);
        continue;
      }
      if (!flag) sawPositional = true;
      if (flag === '--json') {
        const found = name === 'add' ? jsonIds(val) : [];
        if (found == null) unreadable = true;
        else for (const id of found) ids.add(id.toLowerCase());
        continue;
      }
      // OWNER-LINE-LLM-1 (H1): --ids takes space-separated ids too ("Q-1 Q-2"), as decide does.
      for (const p of val.split(flag === '--ids' ? /[\s,]+/ : ',').map((s) => s.trim()).filter(Boolean)) {
        // HF2-OWNER (B3b): in a label flag (--area front-end, --class ci-watch) a hyphenated word is an id only when it
        // reads as one: a digit in it, or no lower case letter (T-1, cicd-RV49, TOKEN-POLL-HINT).
        if (LABEL_FLAGS.has(flag) && ID_TOKEN.test(p) && !/\d/.test(p) && /[a-z]/.test(p)) continue;
        if (ID_TOKEN.test(p) || (DOTTED.test(p) && queueKnows(call, p))) ids.add(p.toLowerCase());
        else if (flag === '--ids') {
          idsWords.push(p.toLowerCase());
          if (!(decideWords && name === 'decide')) unreadable = true;
        } else if (!flag) words.push(p.toLowerCase());
      }
    }
    return { name: name.toLowerCase(), ids: [...ids], words, idsWords, unreadable };
  } catch {
    return { name: '', ids: [], words: [], idsWords: [], unreadable: true }; // error-ignored: fail closed, the call keeps its dialog
  }
}

/**
 * OWNER-LINE-LLM-1 r3 (review L): a decide whose --ids are decide's own words ("all", "1-5,7") passes on a reading only
 * when the reading names those words or at least one id (lenient: the orchestrator states how it read them). Any other
 * call: a non-empty reading is enough. Never throws.
 */
function readingCovers(call) {
  try {
    const reading = readingOf(call);
    if (reading == null) return false;
    const c = callIds(call, { decideWords: true });
    if (c.name !== 'decide' || !c.idsWords.length) return true;
    const text = reading.toLowerCase();
    const tokens = lineTokens(text);
    return c.idsWords.every((w) => text.includes(w)) || [...tokens].some((t) => ID_TOKEN.test(t));
  } catch {
    return false; // error-ignored: no pass; the deny names --reading
  }
}

/**
 * The whole words of an owner line, lower case (ids keep their hyphens). OWNER-LINE-PLAIN-1 r1: with the call and the
 * ids the caller looks for, a dotted word the queue knows as an id is one word too (wholeIds).
 */
function lineTokens(text, call = null, ids = []) {
  const whole = wholeIds(call, ids);
  return new Set(
    String(text ?? '')
      .toLowerCase()
      .split(/[^a-z0-9_.-]+/)
      .flatMap((w) => idWords(w, whole)),
  );
}

/**
 * OWNER-LINE-LLM-1 r3 (owner 17.12): true when the line's words (lineTokens) name the id. A dotted question id
 * (OWNER-LINE-LLM-1.plateau2) is named by the whole id, or by its base id (the part before the first dot), so
 * "X.plateau2 yes", "X plateau2 yes" and "X yes" all name it. OWNER-LINE-PLAIN-1 r1: another dotted id of the queue
 * (X.plateau3) is one word (lineTokens with the call), so it names neither X.plateau2 nor X.
 */
function namesId(tokens, id) {
  if (tokens.has(id)) return true;
  const dot = id.indexOf('.');
  return dot > 0 && tokens.has(id.slice(0, dot));
}

/** r2 (S2-L1): the command words an owner line can name: the owner-answer commands and a few more the queue knows. */
// LOCK-GUARD-1: built from LINE_COMMANDS, so the item 4 commands (question, ask, edit-many) do not change how a line reads.
const LINE_VERBS = new Set([...LINE_COMMANDS, 'cancel', 'merge', 'receive', 'drop', 'unpark', 'hold', 'release']);

/** HF2-OWNER (B3b): the LINE_VERBS words of an owner line that stand right before an id word ("park T-1"), lower case. */
function commandWordsBeforeIds(text, call, ids) {
  const whole = wholeIds(call, ids);
  const words = String(text ?? '')
    .split(/[^A-Za-z0-9_.-]+/)
    .flatMap((w) => idWords(w, whole));
  const out = [];
  for (let i = 0; i + 1 < words.length; i++) {
    const w = words[i].toLowerCase();
    // A word idWords left with its dot is an id (OWNER-LINE-PLAIN-1 r1: "approve X-1.read" is a command word before one).
    if (LINE_VERBS.has(w) && (ID_TOKEN.test(words[i + 1]) || words[i + 1].includes('.'))) out.push(w);
  }
  return out;
}

/**
 * True when the call's own command word stands right before each of its ids, everywhere the line names them, with no other
 * command word since the id before ("Merge T-1, start T-2"; not "Park T-1, merge T-2" or "cancel merge T-1").
 */
function commandLeadsIds(text, call) {
  const c = callIds(call);
  if (c.unreadable || !c.ids.length) return false;
  const whole = wholeIds(call, c.ids);
  const led = new Set();
  let since = []; // the words since the id before
  for (const word of String(text ?? '').split(/[^A-Za-z0-9_.-]+/).flatMap((w) => idWords(w, whole))) {
    const w = word.toLowerCase();
    if (!ID_TOKEN.test(word) && !word.includes('.')) {
      since.push(w);
      continue;
    }
    const own = c.ids.filter((id) => namesId(new Set([w]), id));
    if (own.length && (since.at(-1) !== c.name || since.filter((x) => LINE_VERBS.has(x)).length > 1)) return false;
    own.forEach((id) => led.add(id));
    since = [];
  }
  return c.ids.every((id) => led.has(id));
}

/** The command words that decide which call a line covers. c: callIds of the call; tokens: the line's. */
function lineVerbs(text, call, c, tokens) {
  // r2 (S2-L1): a line that names command words covers only those commands ("approve T-1" never passes park T-1).
  // HF2-OWNER (B3b): for resolve with ids (it only records the owner's answer to the questions the line names) a word
  // counts as a command only right before an id ("approve T-1" still never passes resolve T-1); elsewhere it is the
  // answer's own everyday word ("Yes, add it to the plan for Q-12" answers Q-12, it is no add or plan).
  const answers = c.name === 'resolve' && c.ids.length > 0;
  return answers ? commandWordsBeforeIds(text, call, c.ids) : [...tokens].filter((t) => LINE_VERBS.has(t));
}

/**
 * The other command words of a line that names every id of the call: they, and no missing name, are why the line passes
 * nothing by itself (lineNamesCall). [] when an id is missing or cannot be read, or the line has no other command word.
 */
function otherCommands(text, call) {
  const c = callIds(call);
  if (c.unreadable || !c.ids.length) return [];
  const tokens = lineTokens(text, call, c.ids);
  if (!c.ids.every((id) => namesId(tokens, id))) return [];
  return [...new Set(lineVerbs(text, call, c, tokens))].filter((w) => w !== c.name);
}

/** The --allow-* flags of a call, lower case, without a value. */
const allowFlags = (call) =>
  [...new Set(splitSaid((call?.args ?? []).map(String)).args.map((x) => String(x).toLowerCase().split('=')[0]).filter((x) => x.startsWith('--allow-')))];

/** The source whose security check this call turns off, or null when the call is another one or has a word cli/issues.mjs does not take. */
function checkOffSource(call) {
  const [sub, source, to, ...rest] = splitSaid((call?.args ?? []).map(String)).args.map(String);
  const known = call?.name === 'issues' && sub === 'security-check' && to === 'off' && /^\w[\w.-]*$/.test(source);
  return known && ['', '--by owner'].includes(rest.join(' ')) ? source : null;
}

/** The question to put to the owner about that call (assent.js yesToCheckOff takes a plain yes to it), or null. */
const checkOffQuestion = (call) => (checkOffSource(call) ? `Turn off the security check for ${checkOffSource(call)}?` : null);

/**
 * Is the text only the request to turn that check off, or with question only the question about it? A closed set of forms: any
 * other word can be a no, a condition or about another day, so the owner is then asked.
 */
function asksCheckOff(text, call, question = false) {
  const source = checkOffSource(call)?.replace(/\./g, '\\.');
  if (!source) return false;
  const off = [
    `(?:turn|switch|set) off (?:the )?security[ -]check (?:for|of|on) ${source}`,
    `(?:turn|switch|set) (?:the )?security[ -]check (?:for|of|on) ${source} (?:to )?off`,
    `(?:slå|skru) av sikkerhetssjekken (?:for|på) ${source}`,
  ].join('|');
  const form = question ? `(?:(?:(?:shall|should|may|can) i|do you want me to|skal jeg) )?(?:${off})\\?` : `(?:(?:yes|ja|please),? )*(?:${off})(?:,? (?:please|thanks|takk))?[.!]?`;
  return new RegExp(`^${form}$`, 'iu').test(String(text ?? '').trim());
}

/**
 * OWNER-LINE-3 r1 (S-M1): true when the owner line names what the call acts on: every id of the call as a whole word
 * (case-insensitive); a call with no ids needs its command word or one of its positional words (4+ characters, not a
 * number). False when the ids cannot be read. A quoted line about T-1 never passes a call on Q-9.
 */
function lineNamesCall(text, call, { question = false } = {}) {
  const c = callIds(call);
  if (c.unreadable) return false;
  // PREPUSH-CLEAN-1 (2): a digest-bound decide --apply file is named when the line names every id the file answers.
  const fileIds = c.name === 'decide' ? applyFileIds(call) : null;
  // Before the command words: the closed forms hold one of them ("set").
  if (c.name === 'issues') return !question && asksCheckOff(text, call);
  const tokens = lineTokens(text, call, fileIds ?? c.ids);
  const answers = c.name === 'resolve' && c.ids.length > 0;
  const verbs = lineVerbs(text, call, c, tokens);
  if (verbs.length && !verbs.includes(c.name)) return false;
  if (fileIds) return fileIds.every((id) => namesId(tokens, id));
  if (c.ids.length) {
    if (!c.ids.every((id) => namesId(tokens, id))) return false;
    // cicd-RV48 fix round 2 (owner design 17.12): one command word per line. A line with two or more distinct command
    // words passes no call on ids ("approve T-1, park T-2" passes neither); with one, every id on the line takes it.
    // A line that asks a question orders nothing on its ids ("approve T-1. What about T-2?" passes neither); resolve
    // keeps its answers ("Q-1: yes, why not?" answers Q-1), and `question` (HF-FLOW-C: the text is the question a bare
    // owner yes answers, "Approve T-12?") is one by its nature.
    return new Set(verbs).size <= 1 && (answers || question || !String(text ?? '').includes('?'));
  }
  if (c.name && tokens.has(c.name)) return true;
  return c.words.some((w) => w.length >= 4 && !/^\d+$/.test(w) && tokens.has(w));
}

/**
 * HF-FLOW-C: the short bare assents (the whole line, case-insensitive, end punctuation dropped). A fixed small list:
 * anything longer or with other words keeps lineNamesCall's rules. LANG-WORDS-1 (owner 17.12): English only; a yes in
 * another language is no fast-path assent and takes the --reading path (the orchestrator states its reading).
 */
const BARE_ASSENTS = new Set(['yes', 'yes please', 'yep', 'yeah', 'ok', 'okay', 'sure', 'agreed', 'go ahead', 'do it', 'as recommended']);

/** HF-FLOW-C: true when the owner line is one bare assent and nothing else. */
function isBareAssent(text) {
  const t = ownerLineKey(text).toLowerCase().replace(/[.!]+$/, '').trim();
  return BARE_ASSENTS.has(t);
}

/**
 * HF-FLOW-C: the id words a text names as written (upper case: T-12, KS-S5-REST-1), lower-cased. Prose ("follow-up") is
 * no id. OWNER-LINE-PLAIN-1 r1: with the call and its ids, a dotted word the queue knows as an id counts too (wholeIds).
 * r3: one the queue does not know (T-12.md, an archived T-12.write) is no id here, neither T-12 nor another one.
 */
function askedIds(text, call = null, ids = []) {
  const out = new Set();
  const whole = wholeIds(call, ids);
  for (const w of String(text ?? '').split(/[^A-Za-z0-9_.-]+/).flatMap((x) => idWords(x, whole))) {
    const known = w.includes('.') && !ID_TOKEN.test(w) && queueKnows(call, w);
    if (known || /^[A-Z][A-Z0-9_]*(?:-[A-Z0-9_]+)+(?:\.[A-Za-z_]*\d[A-Za-z0-9_]*)*$/.test(w)) out.add(w.toLowerCase());
  }
  return out;
}

/**
 * HF-FLOW-C: the assistant text without quoted or echoed material: fenced code blocks (an unclosed fence drops the rest),
 * inline code, block quote lines and double-quoted spans. Ids there were shown, not asked about. Removing text only ever
 * drops ids and question marks, so a call on an id that was only quoted is denied.
 */
function ownWords(text) {
  return String(text ?? '')
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/~~~[\s\S]*?(?:~~~|$)/g, ' ')
    .replace(/`(--allow-[\w-]+)`/gi, '$1') // a flag in code marks is asked about, as in "Merge T-1 with `--allow-guard`?"
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/^[ \t]*>.*$/gm, ' ')
    .replace(/"[^"\n]*"|“[^”\n]*”/g, ' ');
}

/**
 * A URL in a text: a scheme or www., up to a space, "…" or a sentence end of another script (。 ！ ？ ؟ । and the rest of
 * Unicode's Sentence_Terminal, ownerCall.js askedQuestions): such a mark ends a sentence with no space after it.
 */
const URL_WORD = /\b(?:[a-z][\w+.-]*:\/\/|www\.)(?:[.!?]|[^\s…\p{Sentence_Terminal}])*/giu;
/** The "?" that starts a URL's query: a query character follows, and no closing mark (a link's ")") stands before it. */
const URL_QUERY = /(?<![)\]}>*"'`~])\?(?=[A-Za-z0-9%&=/#])/g;
/** Every question mark, the Greek one too (U+037E; a text tool can turn that into a semicolon, which is not one). */
const QUESTION_MARK = /[?？﹖؟\u{37e}՞፧⸮⁇-⁉‽❓❔]/u;
const hasQuestionMark = (text) => QUESTION_MARK.test(text.replace(URL_WORD, (url) => url.replace(URL_QUERY, ' ')));

/**
 * SHORT-YES-ANY-1 fix round 2: the one rule for whether an assistant text asks something: a question mark anywhere in
 * its own words (ownWords), wherever it stands in the sentence; the "?" of a URL's query is none. transcript.js askedOf
 * (which text an owner line answers) and assentNamesCall both read it, so no newer question is skipped for an older one.
 */
function asksQuestion(text) {
  return hasQuestionMark(ownWords(text));
}

/** cicd-RV132: does a block quote line of the text ask something? A question set as a quote is still the newest one. */
function quotesQuestion(text) {
  return (String(text ?? '').match(/^[ \t]*>.*$/gm) ?? []).some(hasQuestionMark);
}

/**
 * HF-FLOW-C (owner 16.12): a bare assent ("yes", "ok", "as recommended") names the ids of the call only when the
 * assistant's newest question before that owner line (line.asked, read from the transcript by ownerAnswerOf, never from
 * the call; asksQuestion) names exactly the call's ids: every id of the call, and no other id. The call needs at
 * least one readable id, and the verbs rule of lineNamesCall holds on that text. Anything else is false (fail closed).
 * SHORT-YES-ANY-1 (FR-178): a question about T-1 names T-1.fixcap1 too (namesId), as the owner's own line does, one id of
 * the call per id asked: "T-1 and T-2?" never covers T-1.fixcap1 with T-1.plateau1.
 * OWNER-ASK-FIX-1: a merge override passes only when the question names each of its --allow-* flags. MERGE-YES-PLAIN-1: or,
 * when the merge guard stopped this very merge before the question (stopped), when it plainly asks to merge the task.
 */
function assentNamesCall(line, call, { stopped = false } = {}) {
  if (!line || typeof line.asked !== 'string' || !isBareAssent(line.text)) return false;
  if (!asksQuestion(line.asked)) return false;
  const asked = ownWords(line.asked);
  const c = callIds(call);
  if (c.unreadable || !c.ids.length) return false;
  const named = askedIds(asked, call, c.ids);
  if (named.size !== c.ids.length || !c.ids.every((id) => namesId(named, id))) return false;
  if (![...named].every((n) => c.ids.some((id) => namesId(new Set([n]), id)))) return false;
  const tokens = lineTokens(asked); // it drops the dashes before a flag
  if (!lineNamesCall(asked, call, { question: true })) return false;
  return allowFlags(call).every((f) => tokens.has(f.slice(2))) || (stopped && require('./assent.js').yesCovers(line, call, { ids: c.ids, stopped }));
}

module.exports = {
  applyFileIds,
  applyFileNamed,
  readApplyFile,
  unnamedFileIds,
  idWords,
  callIds,
  readingCovers,
  lineTokens,
  namesId,
  lineNamesCall,
  allowFlags,
  checkOffQuestion,
  asksCheckOff,
  commandWordsBeforeIds,
  otherCommands,
  commandLeadsIds,
  LINE_VERBS,
  BARE_ASSENTS,
  askedIds,
  ownWords,
  URL_WORD,
  hasQuestionMark,
  asksQuestion,
  quotesQuestion,
  assentNamesCall,
};
