// =============================================================
// approval/findings.js: the push guard's finding for a command: the outbound and override text, the strict data
// words line, the time budget answer, the old owner line checks and findingOf itself.
// Split out of lib/approvalAsk.js (SPLIT-APPROVAL-1), which re-exports the public names; no behaviour change.
// =============================================================
'use strict';

const NAMES = require('../productNames.js');
const SC = require('../shellCommands.js');
const { TAIL, MERGE, valueOf, idsOf, callAt, overrideOf, ownerFlagOf, OWNER_ANSWER_COMMANDS, singleQuotedLiteral, byValues, builtIn, POWER_TOKEN, pluginPowerOf } = require('./calls.js');
const { OWNER_SAID_FLAG, readingOf, readingBindsLine, flagOwnerCall, ownerLineKey, splitSaid, SECRET_FLAG, sendsBranch, secretCall, secretCodes, secretQuestion } = require('./ownerSaid.js');
const { groupsOf } = require('./setup.js');
const { CHAT_PATH_NOTE } = require('./awayBridge.js');
const { callIds, readingCovers, lineNamesCall, assentNamesCall, applyFileIds, readApplyFile, unnamedFileIds, allowFlags, otherCommands, checkOffQuestion } = require('./ownerLine.js');
const { assentMode, ASSENT_KEEP_MS, ASSENT_WORDS, looseAssentNamesCall, answerLines, yesCovers, mergeYesLack, choiceAsked, trustWords, lineMode } = require('./assent.js');
const { grantText, GRANT_TOKEN, ALWAYS_RULES, QUEUE_WORK_TOKEN, queueWorkNote, coveringGroup, answerGroup, keptRule, trustCall, unsafeNeighbour, bulkDecideBlocked, recommendedOwnerCall, grantDialogOn, GRANT_DIALOG_NOTE, grantFiles } = require('./grants.js');
const { bareOwnerLine, callKey, variantKey, ownerLineFrom, recordedOwnerAnswer, addOnly, protectedGrant, questionGrantFiles, questionGrantMarked, lineOwnerCall, chatCall, ownerLineSpentDeny, ownerFlagLineDeny, guardStop } = require('./ownerCall.js');
const { ownerLineLateDeny, ownerLineIdsDeny, answerIds, lateQuestions, spendKeys, spendAll, keysSpentWhy, wordGrant, wordGrantDeny, quotesPart, sameOwnerLine, SPENT } = require('./ownerCall.js');
const { yesCoversList } = require('./ownerCall.js');
const { quoteFolded, readyReading, readyStep, saidNeedsSingleQuotes, SINGLE_QUOTES_WHY, SINGLE_QUOTES_FIX } = require('./ownerCall.js');
const { ownerLineNote, callShown } = require('./lineNotes.js');
const { autoSaidRecord, unverifiedSaidRecord, chatApplied } = require('./spend.js');

/** lineMode of a value or a reader; a reader that throws is the default (strict). */
function modeOf(value) {
  try {
    return lineMode(typeof value === 'function' ? value() : value);
  } catch {
    return 'strict'; // error-ignored: the safe default stands
  }
}

/** The reason for a GitHub write: the saved preview's summary, or that no preview matches. */
function outboundText(call, o, outboundPreview) {
  const shown = `\`${NAMES.CLI_NAME} ${call.name === 'issues' ? 'issues report' : call.name} --post\``;
  let p = null;
  try {
    p = typeof outboundPreview === 'function' ? outboundPreview() : null;
  } catch {
    p = null; // no summary; the question stays
  }
  if (!p || p.kind !== o.kind) {
    return `${shown}: a write to GitHub, from the main session. There is no preview to match, so the command will refuse; run it without --post first and read what it lists.`;
  }
  return `${shown}: a write to GitHub, from the main session. It ${require('../ghOutbound.js').dialogSummary(p)}`;
}

/**
 * A JSON file's summary through sum (BOM stripped) and the short sha256 of the bytes it summed (APPLY-DIGEST-1: the
 * `--digest` the command checks), or the fallback text when it cannot be read.
 */
function jsonFileText(file, sum, fallback) {
  try {
    const OB = require('../opsBatch.js');
    const bytes = require('node:fs').readFileSync(require('node:path').resolve(String(file)));
    const r = OB.boundEntries(bytes, undefined);
    return r.error ? fallback : `${sum(r.entries)} (file sha256 ${r.digest})`;
  } catch {
    return fallback;
  }
}
/**
 * APPLY-DIGEST-1: what the dialog says about the binding between the shown content and the run. `s` = the reader's text
 * (with "file sha256 <hex>" when it read the file), `given` = the call's --digest (opsBatch.digestArg).
 */
function digestText(s, given) {
  // Anchored at the end: jsonFileText appends it there, so an answer text quoting the same words never counts.
  const shown = / \(file sha256 ([0-9a-f]{12})\)$/.exec(s)?.[1] ?? null;
  if (given === undefined)
    return ` Not bound to this content: the command runs what the file holds when it runs${shown ? `; add --digest ${shown} to bind it` : ''}.`;
  const g = String(given).trim().toLowerCase();
  if (!/^[0-9a-f]{12,64}$/.test(g)) return ` The --digest value is not a sha256: the command will refuse.`;
  if (shown && g.slice(0, shown.length) !== shown) return ` The file does not match --digest ${g.slice(0, 12)} now: the command will refuse.`;
  return ` Bound by --digest ${g.slice(0, 12)}: the command refuses when the file no longer matches.`;
}
/** PERM-10: what a `decide --apply <file>` round approves (ids and answers cut to 40 characters, never a note). */
const answerFileText = (file) =>
  jsonFileText(file, (j) => require('../queueDecisions.js').answerSummary(j), 'an answer file the guard could not read');
/**
 * PERM-APPLY-1: what an `apply --file <ops.json>` batch approves (ids and operations only).
 * APPLY-DIGEST-1: the dialog reads the file when it asks and cli/decide.mjs reads it again when it runs (the same for
 * `decide --apply`). The text names the short sha256 of the bytes it read; with `--digest <hex>` the command refuses
 * before anything runs when the file no longer matches (digestText says whether the call is bound).
 */
const opsFileText = (file) =>
  jsonFileText(file, (j) => require('../opsBatch.js').opsSummary(j), 'an operations file the guard could not read');

/** The text of the reason for one override. */
function callText(call, o, tip, answersOf = answerFileText, opsOf = opsFileText) {
  const ids = idsOf(call.args ?? []);
  const shown = [NAMES.CLI_NAME, call.name === 'merge-track' ? 'merge' : call.name, ...ids].filter(Boolean).join(' ');
  const flags = o.flags.length ? ` with ${o.flags.join(', ')}` : '';
  const at = tip ? ` (track tip ${String(tip).slice(0, 7)})` : '';
  if (o.rule === 'permission-grant') return `\`${shown}\`${flags}: ${grantText(o)}`;
  // PERM-APPLY-1 and PERM-10: one dialog for a whole batch or /decide round, listing what it approves.
  const byOwner = o.rule === 'override-by-owner';
  const file = byOwner && call.name === 'apply' ? valueOf(call.args ?? [], '--file') : null;
  const answerFile = !file && byOwner && call.name === 'decide' ? valueOf(call.args ?? [], '--apply') : null;
  if (file || answerFile) {
    let s;
    try {
      s = String(file ? opsOf(file) : answersOf(answerFile));
    } catch {
      s = `an ${file ? 'operations' : 'answer'} file the guard could not read`;
    }
    return `\`${shown}\`${flags}: acting as the owner on ${s}, from the main session.${digestText(s, require('../opsBatch.js').digestArg(call.args ?? []))}`;
  }
  const what = {
    'override-flag': 'an override of a merge stop',
    'override-weaken': 'a confirmed weakening of a guard',
    'override-by-owner': 'acting as the owner',
    'override-owner-command': "the owner's own acceptance",
    'override-board-key': "the board's key (every owner action on the board) in a file Claude can read",
  }[o.rule];
  return `\`${shown}\`${flags}${at}: ${what}, from the main session.`;
}

/** PLUGIN-PUSH-1: one of these as a whole word, also in a brace list, a list of arguments or after `=`; `before` adds to what may stand before it. */
const wholeWord = (words, before = '') => new RegExp(`(?:^|[\\s({\\[,;&|=${before}])(?:${words})(?=$|[\\s)}\\],;&|=])`, 'i');
const POWER_WORDS = {
  cli: wholeWord(`(?:${NAMES.CLI_PATTERN})(?:\\.mjs|\\.cmd)?|queue\\.mjs`, '\\\\/'),
  name: wholeWord('plugins|hooks'),
  gives: wholeWord('update|enable|--may'),
  asks: wholeWord('add|update|enable'),
};
/** PowerShell's `(command)` as an argument, which the reading ends at: its words are known only at run time. Quoted text is out first. */
const PAREN_ARG = /\b(?:plugins|hooks)\s[^;&|\n(]*(?<!\$)\(/i;
/** A brace list glued to a word: `updat{e,}` and `--ma{y,}` make any word, so it counts as one that gives. */
const GLUED_LIST = /[\w-]\{[^{}\s]*,[^{}\s]*\}|\{[^{}\s]*,[^{}\s]*\}[\w-]/;
/** Programs that give the command they start a terminal: as a command word, and in any text for the names no prose has. */
const TERMINALS = new Set(['script', 'expect', 'tmux', 'screen', 'dtach', 'abduco', 'socat', 'ssh', 'winpty', 'unbuffer']);
const TERMINAL_WORD = /\b(?:winpty|unbuffer|conpty|node-pty|pty)\b/i;

/** The first heredoc with a quoted delimiter: its operator, the rest of that line with nothing quoted or built in it, and its text. */
const QUOTED_HEREDOC = /<<(-?)[ \t]*(['"])([A-Za-z_][\w-]*)\2(?=[ \t;&|)\n])([^\n'"`\\$<#(]*)\n/;
/** PLUGIN-ASK-1: all that stands beside `cat` when it writes its heredoc to one path with nothing the shell fills in. */
const CAT_TARGET = /^[ \t]*>>?[ \t]*(?:([\w./:-]+)|(['"])([\w ./:-]+)\2)[ \t]*$/;
/** PLUGIN-ASK-1: a note. Another file can run with its name nowhere on the line, as a Makefile, a CMakeLists.txt or a git hook does. */
const NOTE_FILE = /(?<!(?:^|\/)CMakeLists)\.(?:md|txt)$/i;

/**
 * PLUGIN-PUSH-1: the line without its first quoted heredoc, when that is the message of a `git commit -F -` or (PLUGIN-ASK-1)
 * the text a `cat` writes to a file: { text, file }, file being the path or null. Null for every other heredoc.
 */
function withoutDataHeredoc(text) {
  const m = QUOTED_HEREDOC.exec(text);
  // The strict reading of what stands before it: a quote or another heredoc still open there gives null.
  const words = m && strictCommands(text.slice(0, m.index), process.platform)?.at(-1)?.words;
  if (!words || !words.every(lit)) return null;
  const beside = text.slice(words.at(-1).end, m.index);
  if (/[\n;|]/.test(beside)) return null; // the heredoc goes to another command
  const [name, commit, ...rest] = words.map((x) => x.value);
  let file = null;
  if (name === 'cat' && words.length === 1) {
    const target = CAT_TARGET.exec(beside + /^[^;&|)]*/.exec(m[4])[0]);
    file = target && (target[1] ?? target[3]);
    if (!file) return null;
  } else if (name !== 'git' || commit !== 'commit' || !/(?:^| )(?:-F ?|--file[ =])-(?: |$)/.test(rest.join(' '))) return null;
  const lines = text.slice(m.index + m[0].length).split('\n');
  const end = lines.findIndex((l) => (m[1] ? l.replace(/^\t+/, '') : l) === m[3]);
  return end < 0 ? null : { text: [text.slice(0, m.index) + m[4], ...lines.slice(end + 1)].join('\n'), file };
}

/**
 * PLUGIN-ASK-1: can nothing on the line run one of the files cat wrote? Each name stands there once, in any case and quotes, no
 * command is a path, and no word is a glob or a brace list. A file that is no note: only READS_ONLY programs beside it.
 */
function onlyWritten(files, text, read) {
  const line = text.replace(/["'\\]/g, '').toLowerCase();
  const once = (file) => {
    const name = file.split('/').pop().toLowerCase();
    return name !== '' && line.split(name).length === 2;
  };
  return (
    files.every(once) &&
    !read.commands.some((c) => /[/\\]/.test(c.t[c.i0]) || /[*?[\]{}]/.test(c.t.slice(c.i0).join(' '))) &&
    (files.every((f) => NOTE_FILE.test(f)) || read.commands.every((c) => READS_ONLY.has(c.t[c.i0])))
  );
}

/** PLUGIN-PUSH-1: the line with each `git commit -m "$(cat <<'EOF' ...)"` message as the word TEXT; as it is when none can be read. */
function withoutMessageWords(text) {
  let out = text;
  for (const { words } of [...(strictCommands(text, process.platform) ?? [])].reverse()) {
    if (!lit(words[0]) || words[0].value !== 'git' || words[1]?.value !== 'commit') continue;
    for (let k = words.length - 1; k > 1; k--) {
      const x = words[k];
      const quoted = x.subs === 1 && !x.built && /^"\$\([ \t]*cat[ \t]+<<-?[ \t]*['"]/.test(text.slice(x.start, x.end));
      if (quoted && ['-m', '--message', '-am'].includes(words[k - 1].value)) out = `${out.slice(0, x.start)}TEXT${out.slice(x.end)}`;
    }
  }
  return out;
}

/**
 * PLUGIN-PUSH-1: the line and its reading without the heredoc text it gives to git commit or writes to a file with cat, which the
 * shell runs nothing of. Only when the rest is read in full: a pipe into a shell can run what git prints of a message, and a later
 * command the file (onlyWritten). Otherwise the line as it is.
 */
function withoutDataText(text, read) {
  const asIs = { text, read };
  if (!text.includes('<<')) return asIs;
  try {
    let bare = text;
    const files = [];
    for (let next = withoutDataHeredoc(bare); next; next = withoutDataHeredoc(bare)) {
      bare = next.text;
      if (next.file) files.push(next.file);
    }
    bare = withoutMessageWords(bare);
    if (bare === text) return asIs;
    const bareRead = SC.commandList(bare);
    if (files.length && !onlyWritten(files, bare, bareRead)) return asIs;
    return SC.fullyRead(bare, bareRead) || onlyLiteralCalls(bare, bareRead) ? { text: bare, read: bareRead } : asIs;
  } catch {
    return asIs; // error-ignored: fail closed, the text counts as part of the line
  }
}

/**
 * PLUGIN-PUSH-1: a line that may give a plugin an ASKED_POWERS word in a part the reading cannot see into: why, as the step
 * that is missing, or null. (1) It is not read in full (SC.fullyRead), and names the CLI, plugins or hooks, and update or
 * --may: a brace list, xargs, a pipe into a shell, an alias, or a heredoc withoutDataText left in it: SC.fullyRead takes a
 * cat into a file as text, also when make or git commit on the line can run that file. (2) An add, update or enable that something
 * gives a terminal: its questions are then answered by the line, so no --yes and no --may stands in it. Whole words only, so
 * a path is none.
 */
function powerUnread(line, lineRead) {
  const { text, read } = withoutDataText(line, lineRead);
  const forms = [text.replace(/\\[nrt]/g, ' '), text.replace(/\\/g, ''), text.replace(/\\/g, '/')].map((s) => s.replace(/["'`^]/g, ''));
  const has = (re) => forms.some((s) => re.test(s));
  if (!has(POWER_WORDS.cli) || !has(POWER_WORDS.name)) return null;
  const inFull = !text.includes('<<') && SC.fullyRead(text, read);
  if (PAREN_ARG.test(text.replace(/"([^"]*)"|'([^']*)'/g, (_, a, b) => (/^[\w-]*$/.test(a ?? b) ? (a ?? b) : 'Q')))) return 'write each word out, with no command in parentheses';
  if ((has(POWER_WORDS.gives) || has(GLUED_LIST)) && !inFull && !onlyLiteralCalls(text, read)) return 'write the command out on its own line, with nothing around it';
  if (has(POWER_WORDS.asks) && (read.commands.some((c) => TERMINALS.has(c.word)) || (TERMINAL_WORD.test(text) && !onlyLiteralCalls(text, read)))) return 'run it with no terminal around it, with each power in --may, and --yes for add and update';
  return null;
}

/**
 * PLUGIN-PUSH-1: the plugins or hooks command at this place that gives an ASKED_POWERS word (calls.js pluginPowerOf), with
 * the call read from its raw words (a flag before the command word hides it from queueCall), or null. inner: it stands
 * behind `heavy --`, where --owner-said never reaches it.
 */
function powerCallAt(t, i0, line, held) {
  const call = callAt(t, i0);
  if (!call) return null;
  const args = t.slice(Math.max(0, t.length - (call.args ?? []).length - 1)).map(String);
  const words = splitSaid(args).args;
  const power = pluginPowerOf(words, { line, held });
  if (power) return { ...power, inner: false, call: { name: 'plugins', args, line } };
  const at = RUNS_WORDS.has(words[0]) ? words.indexOf('--') : -1;
  const inner = at > 0 ? powerCallAt(words.slice(at + 1), 0, line, held) : null;
  return inner && { ...inner, inner: true };
}

/** Commands that change the folder the next ones run in, and the variables that name the project (projectRoot.js, queueConfig.js) or where a cd goes. */
const MOVES = new Set(['cd', 'pushd', 'popd', 'chdir', 'sl', 'set-location', 'push-location', 'pop-location']);
const PROJECT_VARS = /\b(?:QUEUE_ROOT|QUEUE_CONFIG|RAVENSEAT_PROJECT_DIR|CLAUDE_PROJECT_DIR|CDPATH)\b/i;

/**
 * PLUGIN-PUSH-1: may the call c run in another project than the session's, so that what its plugins hold is not known? The line
 * names a PROJECT_VARS variable, env gives the call a folder, or a folder change stands before it (anywhere, in a line with a
 * loop) that sameProject does not take for this project. Read as the shell of the tool does, or as every shell when it is not known.
 */
function runsElsewhere(c, read, text, { tool, sameProject }) {
  if (PROJECT_VARS.test(text.replace(/["'`\\^]/g, '')) || c.t.slice(0, c.i0).some((w) => /^(?:-\w*C|--chdir)/.test(w))) return true;
  const otherShell = { Bash: 'ps', PowerShell: 'posix' }[tool];
  const key = JSON.stringify(c.t);
  return (read.readings ?? [read.commands]).some((list, i) => {
    if (otherShell && read.kinds?.[i] === otherShell) return false;
    const at = read.unsure.length ? -1 : list.map((x) => JSON.stringify(x.t)).lastIndexOf(key);
    const moves = (at < 0 ? list : list.slice(0, at)).filter((x) => MOVES.has(x.word));
    return moves.length > 0 && !sameProject(moves.map((x) => x.t.slice(x.i0 + 1).map(String)));
  });
}

/** What an update keeps when runsElsewhere: not known, so calls.js pluginPowerOf takes it as unread. */
const heldUnknown = () => {
  throw new Error('the plugins of another project');
};

/** The words that say yes: the English assent heads (assent.js) and the Norwegian ones, the longest first. */
const YES_HEADS = [...ASSENT_WORDS.heads, ['som', 'anbefalt'], ...'ja jo jepp japp greit gjerne godkjent godkjenn kjør'.split(' ').map((w) => [w])];
/** The words that may stand beside them. Never add one that can turn a yes around (from, take, remove, all, can). */
const YES_BESIDE = new Set('give gi gir to til with med for the and og plugin pluginen power powers please thanks takk 👍 ✅'.split(' '));

/**
 * PLUGIN-PUSH-1 (owner 23.12): a yes that needs no --reading: the line names the plugin and each power, has a yes word, and holds
 * nothing but YES_BESIDE words and where the plugin comes from, as one whole phrase (PLUGIN-ASK-1: a folder name can hold a no). So
 * a no, a question or any other word needs a reading, in every language. The word all is an everyday word and is never clear.
 */
function clearYes(text, names, from) {
  const wordsOf = (x) => quoteFolded(x).normalize('NFC').toLowerCase().split(/[\s,;:!()]+/).map((w) => w.replace(/\.+$/, '')).filter(Boolean);
  const said = wordsOf(text);
  if (names.includes('all') || !names.every((n) => said.includes(n))) return false;
  const full = wordsOf(from ?? '');
  const sources = [full, full.slice(0, 2).join(' ') === 'the folder' ? full.slice(2) : []].filter((s) => s.length);
  const words = [];
  for (let i = 0; i < said.length; ) {
    const at = ['from', 'fra'].includes(said[i]) ? i + 1 : i;
    const source = sources.find((s) => s.every((w, k) => said[at + k] === w));
    if (!source && !names.includes(said[i])) words.push(said[i]);
    i = source ? at + source.length : i + 1;
  }
  let yes = false;
  for (let i = 0; i < words.length; ) {
    const head = YES_HEADS.find((h) => h.every((w, k) => words[i + k] === w));
    if (!head && !YES_BESIDE.has(words[i])) return false;
    yes ||= Boolean(head);
    i += head?.length ?? 1;
  }
  return yes;
}

/**
 * PLUGIN-PUSH-1: does the owner's chat line say yes to this plugin's power? { line, byReading } or { why }, the step that is
 * missing. As a merge override: --by owner, the whole line in --owner-said (at most 30 minutes old), and the line is a clear
 * yes (clearYes), or a --reading that quotes it names the plugin and each power (readingBindsLine). The owner sees the reading.
 */
function powerYes(power, newest, now) {
  const { call, plugin, powers } = power;
  if (power.inner) return { why: 'run it alone, not behind another command' };
  if (power.unread && power.elsewhere) return { why: "run it from the project's own folder, with no other folder and no QUEUE_ROOT, QUEUE_CONFIG or CDPATH on the line" };
  if (power.unread || !plugin) return { why: 'write the plugin and each power out, with nothing the shell fills in' };
  const { raw } = splitSaid(call.args);
  const by = byValues(call.args);
  const names = [plugin, ...powers];
  const flags = `--by owner --owner-said "<their line, word for word>" --reading "${names.join(' ')}: yes because '<their line>'"`;
  if (raw == null || !by.length || by.some((v) => v !== 'owner')) return { why: `ask the owner in chat, and after their yes run it alone with ${flags}` };
  if (builtIn(call, raw)) return { why: `${SINGLE_QUOTES_WHY}: ${SINGLE_QUOTES_FIX}` };
  const line = [newest, ...(newest?.loose?.earlier ?? [])].find((x) => x && !lineIsOld(x, now) && sameOwnerLine(raw, x.text));
  if (!line) return { why: "its --owner-said is not one of the owner's whole chat lines of the last 30 minutes: ask the owner in chat" };
  if (clearYes(line.text, names, power.from)) return { line, byReading: false };
  if (readingBindsLine(readingOf(call), line.text, names)) return { line, byReading: true };
  return { why: `the owner's line is no clear yes to ${names.join(' and ')} (alone it counts only with a yes, each name and no other words of its own, and never with "all"): if it says yes to this, run it again with ${flags}; if it is a no or about something else, do not run it` };
}

/**
 * PLUGIN-PUSH-1: the note about a power that passed on the owner's line, or null: with a --reading, so the owner sees how the
 * line was read, and when the line does not say where the plugin comes from (another repository can have the same name).
 */
function powerNote({ sub, plugin, from, powers, call }, { line, byReading }) {
  const open = from && !line.text.toLowerCase().includes(from.toLowerCase());
  if (!byReading && !open) return null;
  const read = byReading ? `, read as: ${noteWords(readingOf(call))}` : '';
  return `OWNER LINE (note): ${NAMES.CLI_NAME} plugins ${sub} gave ${[plugin, ...powers].join(' ')}${from ? ` from ${from}` : ''} on the owner's line "${noteWords(line.text)}"${read}. Show the owner ${byReading ? `this reading${open ? ' and this source' : ''}` : 'this source, which the line does not name'}.`;
}

/** PLUGIN-PUSH-1: the question for such a command: the plugin, its source, the power, what cannot be undone, and the step that is missing. */
function powerText({ sub, plugin, from, powers, unread }, why) {
  let texts = {};
  try {
    texts = require('../pluginFetch.js').POWER_TEXT;
  } catch {
    texts = {}; // error-ignored: the words alone; the question stays
  }
  const who = plugin ? `the plugin ${plugin}` : 'a plugin';
  const what = powers.map((w) => (texts[w] ? `${w} (${texts[w]})` : w)).join(' and ');
  const does = !powers.length
    ? `may give ${who} push-override, push-force or all: the guard cannot read which powers it names or has`
    : sub === 'update'
      ? `gives new code to ${who}, which has ${what} or gets it now`
      : `gives ${who} ${what}`;
  return `\`${[NAMES.CLI_NAME, 'plugins', sub].filter(Boolean).join(' ')}\` ${does}${powers.length && unread ? ', and maybe more' : ''}, from the main session.${from ? ` Source: ${from}.` : ''} OWNER LINE: ${why}.`;
}

/** A line that names the queue CLI and an override token, for the parts the reading cannot see into. */
const OVERRIDE_TOKEN = new RegExp(`--allow-|--force|--i-understand|--key-file|--post\\b|--apply-recommended\\b|--(?:set-)?by[\\s=]+["']?(?:owner|theboard)\\b|\\b(?:surface|owner-log)\\s+accept\\b|\\bhelpers\\s+approve\\b|\\bsettings\\s+set\\s+\\S*permissions\\.|${POWER_TOKEN.source}`, 'i');
// pg2 R3: the CLI word ends there (?![-\w]), so a file name such as `ravenseat-flow.html` or a folder `cq-wt` is no call.
const QUEUE_SHAPED = new RegExp(`(^|[\\s"'\`(;&|\\\\/])((?:${NAMES.CLI_PATTERN})(?:\\.mjs|\\.cmd)?|queue\\.mjs|queue-board\\.mjs|merge-track\\.mjs)\\b(?![-\\w])`, 'i');
/**
 * pg2 R3: an unread line asks when the CLI word and an override token share a quote-aware segment (a pipe joins its
 * segments), when a queue call has a built argument, or anywhere in the line when the CLI word may sit in code the
 * reading cannot follow (eval/iex, `npx -c`, an opaque command, a heredoc, an unsure part other than a loop keyword).
 */
const EVAL_LINE = (text) =>
  /(^|[\s;&|({'"`])(?:eval|iex|invoke-expression)\b/i.test(text) || /\b(?:npx|pnpx|bunx|exec)\b[^;&|]*\s(?:-c|--call)(?:\s|=)/i.test(text);
function opaqueCodeLine(text, read) {
  if (!QUEUE_SHAPED.test(text)) return false;
  if (EVAL_LINE(text) || /<<-?\s*['"]?[A-Za-z_]/.test(text)) return true;
  if (read.unsure.some((x) => !/^a shell keyword the reading does not follow /.test(x))) return true;
  return read.commands.some((c) => c.opaque && QUEUE_SHAPED.test(c.t.slice(c.i0).join(' ')));
}
function quoteAwareSegments(text) {
  const out = [];
  for (const seg of SC.segments(text)) {
    if (seg.afterPipe && out.length) out[out.length - 1] += ` | ${seg.text}`;
    else out.push(seg.text);
  }
  return out;
}
// The a23dc05c CLI word test (no word end), for the lines the reading did not fully see.
const QUEUE_SHAPED_OLD = new RegExp(`(^|[\\s"'\`(;&|\\\\/])((?:${NAMES.CLI_PATTERN})(?:\\.mjs|\\.cmd)?|queue\\.mjs|queue-board\\.mjs|merge-track\\.mjs)\\b`, 'i');
/** pg2 fix round 2: a line not fully read (SC.fullyRead) keeps the old rule: CLI word and token anywhere. */
function overrideUnreadShaped(command, read) {
  const text = String(command ?? '');
  if (!OVERRIDE_TOKEN.test(text)) return false;
  if (!SC.fullyRead(text, read)) return QUEUE_SHAPED_OLD.test(text);
  if (opaqueCodeLine(text, read)) return true;
  if (quoteAwareSegments(text).some((seg) => QUEUE_SHAPED.test(seg) && OVERRIDE_TOKEN.test(seg))) return true;
  return read.commands.some((c) => (callAt(c.t, c.i0)?.args ?? []).some((a) => SC.isBuiltWord(a) && !singleQuotedLiteral(a, text)));
}

/** The task ids of the queue calls in a line (the same ids the reason names), at most three. For away mode's record. */
function taskIdsOf(command) {
  try {
    const read = SC.commandList(String(command ?? ''));
    const ids = read.commands.flatMap((c) => {
      const call = callAt(c.t, c.i0);
      return call ? idsOf(call.args ?? []) : [];
    });
    return [...new Set(ids)].slice(0, 3);
  } catch {
    return [];
  }
}

/**
 * The board's API from a shell line: the key header, or the board's port on a loopback address with /api/.
 * @param {string} command @param {number} [boardPort]
 */
function boardApi(command, boardPort = 2000) {
  const s = String(command ?? '');
  if (/x-queue-key/i.test(s)) return true;
  const re = /(?:localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|\[::1\]|0\.0\.0\.0):(\d{1,5})\/api\//gi;
  for (const m of s.matchAll(re)) if (Number(m[1]) === Number(boardPort)) return true;
  return false;
}

// ---- GUARD-ARGV: a heredoc note that is only an argument ---------------------------------------------------------
// A word `"$(cat <<'EOF' … EOF)"` given to a queue call (or git commit -m) is one argv word of data in bash. A strict
// POSIX reading (dataWordsLine) rewrites such words as one plain word (the text, else TEXT) so overrideFinding can judge
// the line. Fail closed: anything outside the narrow grammar, or that PowerShell or bash 3.2 would read another way,
// keeps today's reading. Why: plans/reports/stops-2026-12-09.md R1.

/** A word that needs no quoting and holds nothing the reading treats as built (no $, @, %). */
const DATA_PLAIN = /^[A-Za-z0-9_.:/+,=-]+$/;
/** Quote characters PowerShell reads as quotes and bash does not. */
const SMART_QUOTES = /[‘-‟]/;

/** On darwin only (bash 3.2): whether this heredoc body could end `$( )` or its double quote early (fail closed). */
function bash3Unsafe(text, platform) {
  if (platform !== 'darwin') return false;
  if (text.includes('"')) return true;
  let depth = 0;
  for (const c of text) {
    if (c === '(') depth++;
    else if (c === ')' && --depth < 0) return true;
  }
  if (depth) return true;
  depth = 0;
  for (let k = 0; k < text.length; k++) {
    const c = text[k];
    if (c === '\\') k++;
    else if (c === "'") {
      k = text.indexOf("'", k + 1);
      if (k < 0) return true;
    } else if (c === '`' || (c === '$' && '({['.includes(text[k + 1] ?? ''))) return true;
    else if (c === '(') depth++;
    else if (c === ')' && --depth < 0) return true;
  }
  return depth !== 0;
}

/** `$(cat <<'D' … D)` at s[i]: { end, value } (end past the `)`), or null. */
function catHeredocAt(s, i, platform = process.platform) {
  const head = /^\$\([ \t]*cat[ \t]+<<(-?)[ \t]*(?:'([A-Za-z_][\w-]*)'|"([A-Za-z_][\w-]*)"|([A-Za-z_]\w*))[ \t]*\n/.exec(s.slice(i));
  if (!head) return null;
  const tabs = head[1] === '-';
  const delim = head[2] ?? head[3] ?? head[4];
  const body = [];
  let at = i + head[0].length;
  for (;;) {
    const nl = s.indexOf('\n', at);
    if (nl < 0) return null; // no closing line followed by `)`
    const raw = s.slice(at, nl);
    if (raw.includes('\r')) return null;
    at = nl + 1;
    const line = tabs ? raw.replace(/^\t+/, '') : raw;
    if (line === delim) break;
    body.push(line);
  }
  const text = body.join('\n');
  // An unquoted delimiter expands $, ` and \ in the body: then it is not a known text.
  if (head[4] != null && /[$`\\]/.test(text)) return null;
  if (bash3Unsafe(text, platform)) return null;
  const close = /^[ \t\n]*\)/.exec(s.slice(at));
  if (!close) return null;
  return { end: at + close[0].length, value: text.replace(/\n+$/, '') };
}

/** One plain word for a known heredoc text: the text when it is a plain word, else TEXT. */
const plainOf = (x) => (DATA_PLAIN.test(x.trim()) && !x.trim().startsWith('-') ? x.trim() : 'TEXT');

/** The flags a heredoc text may not start with (OVERRIDE_TOKEN's flags), any case, as a prefix (fail closed). */
const OVERRIDE_START = /^--(?:allow-|force|i-understand|key-file|post|apply-recommended|by|set-by)/i;

/** A heredoc text that starts with `-`: -TEXT, or null when it starts like an override flag. */
const dashPlainOf = (x) => (OVERRIDE_START.test(x.trimStart()) ? null : '-TEXT');

/** A `$` at s[i] in word w (inQuotes: inside double quotes): the index past it, or 0 when the reading stops. */
function dollarAt(s, i, w, inQuotes, platform) {
  const n = s[i + 1];
  if (n === '(') {
    if (!inQuotes) return 0; // an unquoted $( ) is split into words: not one known word
    const h = catHeredocAt(s, i, platform);
    if (!h) return 0;
    if (!w.subs) w.lit = w.value;
    w.subs++;
    w.value += h.value;
    return h.end;
  }
  if (n === "'" || n === '"') return 0; // $'…' and $"…" (in quotes, `"$"` is rare enough to leave to today's reading)
  if (n === '{') {
    const e = s.indexOf('}', i + 2);
    if (e < 0 || /["'`$(\\]/.test(s.slice(i + 2, e))) return 0;
    w.built = true;
    return e + 1;
  }
  const v = /^\$(?:[A-Za-z_]\w*|[0-9?#@*!$-])/.exec(s.slice(i));
  if (v) {
    w.built = true;
    return i + v[0].length;
  }
  w.value += '$';
  return i + 1;
}

/**
 * The simple commands of a line read the strict POSIX way: [{ words: [{ start, end, value, built, subs, lit }] }], or
 * null outside the grammar. Redirections are left out.
 */
function strictCommands(s, platform) {
  const commands = [];
  let words = [];
  let w = null;
  let target = false; // the next word is a redirection's file
  let sep = ''; // the separator before the command being read: '|' for a pipe ('|' or '|&'), else ';' '&&' '\n' …
  const endWord = (at) => {
    if (w) {
      w.end = at;
      if (target) target = false;
      else words.push(w);
    }
    w = null;
  };
  const endCommand = (at) => {
    endWord(at);
    if (target) return false; // a redirection with no file
    if (words.length) commands.push({ words, after: sep });
    words = [];
    return true;
  };
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (SMART_QUOTES.test(c)) return null;
    if (c === ' ' || c === '\t') {
      endWord(i);
      i++;
      continue;
    }
    if (c === '\n' || c === ';' || c === '|' || (c === '&' && s[i + 1] !== '>')) {
      if (!endCommand(i)) return null;
      const two = (c === '|' && (s[i + 1] === '|' || s[i + 1] === '&')) || (c === '&' && s[i + 1] === '&');
      sep = c === '|' && s[i + 1] !== '|' ? '|' : two ? s.slice(i, i + 2) : c;
      i += two ? 2 : 1;
      continue;
    }
    if (c === '<' || c === '>' || c === '&') {
      // A redirection: an fd number right before it belongs to it; it takes the next word as its file unless >&N.
      if (s.startsWith('<<', i) || s.startsWith('<#', i) || s.startsWith('<(', i) || s.startsWith('>(', i)) return null;
      if (w && !(/^\d+$/.test(w.value) && !w.built && !w.subs)) endWord(i);
      w = null;
      const r = /^(?:&>>?|[<>]>?\|?)(&(?:\d+|-))?/.exec(s.slice(i));
      if (!r) return null;
      i += r[0].length;
      if (!r[1]) target = true;
      continue;
    }
    if ('(){}`#*?[]'.includes(c)) return null;
    if (c === '@' && (s[i + 1] === "'" || s[i + 1] === '"')) return null;
    w = w ?? { start: i, end: i, value: '', built: false, subs: 0, lit: null };
    if (c === "'") {
      const e = s.indexOf("'", i + 1);
      if (e < 0 || SMART_QUOTES.test(s.slice(i + 1, e))) return null;
      w.value += s.slice(i + 1, e);
      i = e + 1;
      continue;
    }
    if (c === '\\') {
      const n = s[i + 1];
      if (n == null || `"'\`$#\n\r \t\\`.includes(n)) return null;
      w.value += n;
      i += 2;
      continue;
    }
    if (c === '$') {
      i = dollarAt(s, i, w, false, platform);
      if (!i) return null;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      for (;;) {
        const q = s[j];
        if (q == null || SMART_QUOTES.test(q) || q === '`') return null;
        if (q === '"') break;
        if (q === '\\') {
          // bash and PowerShell end the string at the same quote only when no backslash stands before ", $ or `.
          if (s[j + 1] === '\\') {
            w.value += '\\';
            j += 2;
            continue;
          }
          if (s[j + 1] == null || `"$\`\n\r`.includes(s[j + 1])) return null;
          w.value += '\\';
          j++;
          continue;
        }
        if (q === '$') {
          j = dollarAt(s, j, w, true, platform);
          if (!j) return null;
          continue;
        }
        w.value += q;
        j++;
      }
      i = j + 1;
      continue;
    }
    w.value += c;
    i++;
  }
  return endCommand(s.length) ? commands : null;
}

/** The programs that may only read the output of a queue call behind a pipe (`… 2>&1 | tail -5`). */
const INERT_TAIL = new Set(['tail', 'head', 'cut', 'grep']);

/** A word with only literal text (no heredoc, nothing built at run time). */
const lit = (x) => Boolean(x) && !x.subs && !x.built;

/** A command after a pipe that is one of INERT_TAIL by its plain name, with only literal words. */
const inertTail = (words, after) => after === '|' && INERT_TAIL.has(words[0].value) && words.every((x) => !x.subs && !x.built);

/** The line with each data-only heredoc note as one plain word, or null (none, or the strict reading stops). Pure. */
function dataWordsLine(command, platform = process.platform) {
  const s = String(command ?? '');
  if (!/<</.test(s) || /(^|\s)--%(\s|$)/.test(s)) return null;
  let commands = null;
  try {
    commands = strictCommands(s, platform);
  } catch {
    commands = null; // fail closed: today's reading
  }
  if (!commands) return null;
  const edits = [];
  const parts = [];
  for (const { words, after } of commands) {
    const t = words.map((x) => x.value);
    // The command name must be literal text: a heredoc there could be `heavy`, which runs the words after `--`.
    const named = callAt(
      words.map((x) => (x.subs || x.built ? '\u0000' : x.value)),
      0,
    );
    const call = named && !String(named.name).includes('\u0000') ? named : null;
    const isCommit = lit(words[0]) && lit(words[1]) && SC.commandWord(t[0]) === 'git' && t[1] === 'commit';
    // GUARD-ARGV r1 H1: nothing else in the line may rebind `cat`.
    if (!call && !isCommit && !inertTail(words, after)) return null;
    parts.push({ words, t, call, isCommit });
  }
  for (const { words, t, call, isCommit } of parts) {
    for (let k = 1; k < words.length; k++) {
      const x = words[k];
      if (!x.subs || x.built || words.slice(0, k).some((y) => y.built)) continue;
      const queue = Boolean(call) && call.name !== 'heavy' && !t.slice(1, k).includes('--');
      const commit = !call && isCommit && ['-m', '--message', '-am'].includes(t[k - 1]);
      const m = /^(--?[A-Za-z][\w-]*)=([\s\S]*)$/.exec(x.value);
      let plain = null;
      if (queue && !/^\s*-/.test(x.value)) plain = plainOf(x.value);
      else if (queue && m && x.lit != null && x.lit.length > m[1].length) plain = `${m[1]}=${plainOf(m[2])}`;
      else if (queue) plain = dashPlainOf(x.value);
      else if (commit) plain = 'TEXT';
      if (plain != null) edits.push({ start: x.start, end: x.end, plain });
    }
  }
  if (!edits.length) return null;
  let out = s;
  for (const e of edits.sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.plain + out.slice(e.end);
  return out;
}

/**
 * The approval ask for a main session shell line, or null: { decision: 'ask', rule, reason, approval: true }.
 * o: ask, queueWork (queueWorkOn), boardPort, tipOf(id), platform, ownerLine (the owner's latest chat message, or a
 * reader), ownerSpend(key) (true only on first use). Without ownerLine and ownerSpend no owner call passes.
 * ownerLineMode (OWNER-LINE-3, the hidden row approvals.ownerLine, a value or a reader): 'strict' (missing = the
 * default) once denied a line owner call whose line did not name it (the owner-line-stale deny, gone);
 * LOCK-GUARD-1: an unnamed line passes with a note (takeOwnerLineNotes), a spent
 * one passes, a newest line over 30 min old is denied ({ rule: 'owner-line-old' }, owner 17.12; o.now sets the clock) and
 * no line keeps the dialog; 'ask' keeps the dialog. ownerRecord(entry): the record of a line taken for a call with no
 * --owner-said. protectedGrantDialog (GRANT-DIALOG-OPT-1, the advanced row
 * approvals.protectedGrantDialog, a value or a reader): 'off' lets a protected-file grant pass on the owner line;
 * 'on' (missing = the default) keeps its dialog, whose reason then names the setting (GRANT_DIALOG_NOTE).
 * ownerAssent (OWNER-YES-1, the hidden row approvals.assent, a value or a reader): 'loose' widens the owner line (a short
 * assent covers the ids its question part named, an older line stays usable 30 min); anything else, a missing option too, is 'rigid' (HF-FLOW-C as before). The push guard passes 'loose'
 * for a missing key, the setting's default.
 * deliver (SECRET-YES-1, merge.deliver; missing = 'local'): with any other value, null for one that can not be read too, a
 * merge --allow-secret passes only on the owner's line, whatever ask, queueWork and ownerLineMode say, else it is a deny.
 */
function overrideFinding(command, o = {}) {
  if (typeof o.ownerLine === 'function') {
    const memo = { done: false, value: null };
    const read = o.ownerLine;
    o = { ...o, ownerLine: () => ownerLineFrom(read, memo) };
  }
  o = { ...o, spent: new Map() };
  // ASK-OFF: with ask exactly false only ALWAYS_RULES ask, plus (PERM-12) QUEUE_WORK_RULES under a group in force.
  if (o.ask === false) o = { ...o, outboundOnly: true, queueWork: groupsOf(o.queueWork) };
  const plain = dataWordsLine(command, o.platform ?? process.platform);
  if (plain != null) {
    const clean = findingOf(plain, o, true);
    if (clean !== UNREAD) return clean;
  }
  // PLF-29: an alias or shell function next to the CLI word and an override token is one unread queue call.
  if (mayHideSecret(command, o.deliver) && WRAPPER_DEFS.some((re) => re.test(command)) && !onlyLiteralQueueCalls(command)) return unreadSecretDeny();
  const byGroup = o.outboundOnly && o.queueWork && QUEUE_WORK_TOKEN.test(command);
  if ((!o.outboundOnly || byGroup || POWER_TOKEN.test(command)) && aliasWrapsQueue(command)) {
    return {
      decision: 'ask',
      rule: 'override-unread',
      approval: true,
      reason: `Approval: A queue command with an override flag behind an alias or a shell function that the guard cannot read, from the main session.${byGroup ? ` ${queueWorkNote(o.queueWork.queueWork ? 'queueWork' : 'queueRead')}` : ''} ${TAIL}`,
    };
  }
  return findingOf(command, o, false);
}

/**
 * SECRET-YES-1: can the part of a line the guard cannot read hold a merge --allow-secret that sends a branch? The line names
 * the CLI anywhere, also right after a "=" (`alias m=ravenseat`), and holds the parts of the flag.
 */
const CLI_ANYWHERE = new RegExp(`(?<![\\w-])(?:${NAMES.CLI_PATTERN}|queue|queue-board)\\b`, 'i');
function mayHideSecret(command, deliver) {
  const text = String(command ?? '').replace(/['"`\\^]/g, ''); // the shell takes these out of a word
  return sendsBranch({ deliver }) && /allow-/i.test(text) && /secret/i.test(text) && CLI_ANYWHERE.test(text);
}
const unreadSecretDeny = () => ownerFlagLineDeny({ name: 'merge', args: [SECRET_FLAG], deliver: null }, 'unread');

/** PERM-12D: the line text that looks like a push, a deploy or a migration (the critical shapes the time budget keeps asking for). */
const CRITICAL_SHAPED = [
  (t) => /git/i.test(t) && /\bpush\b(?!-)|send-pack/i.test(t), // lib/pushGuard.js pushShaped
  (t) => /\bdb\s+push\b|\bdeploy\b|\bmigrat\w*|\bprod(?:uction)?\b/i.test(t),
  (t) => /(^|[\s;&|("'`\\/{])gh(\.exe)?(?=$|[\s;&|)"'`}])/i.test(t), // a gh call (hook-push-guard.mjs GH_SHAPED)
  (t) => OVERRIDE_TOKEN.test(t) || QUEUE_WORK_TOKEN.test(t) || /\bsettings\s+set\b/i.test(t),
];

/** Whether the hook keeps a decision once the time budget ran out: a deny or ask stands, an allow does not. */
function keepsDecisionAfterBudget(decision, budgetOut) {
  return Boolean(decision) && !(budgetOut && decision === 'allow');
}

/** PERM-12D: the answer when the push guard ran out of time: a critical-shaped line asks, any other is denied. */
function timeBudgetAnswer(command, budgetText) {
  const t = String(command ?? '');
  if (CRITICAL_SHAPED.some((f) => f(t))) return { decision: 'ask', reason: budgetText };
  return { decision: 'deny', reason: `Guard timed out, run the same command again. ${budgetText}` }; // refusal: time-budget
}

/** PLF-29: the ways a line can define a name that runs other words later (matched anywhere; a false match only asks). */
const WRAPPER_DEFS = [
  /(^|[\s;&|({])(?:alias|set-alias|new-alias|sal|nal)\s/i, // bash alias; PowerShell Set-Alias / New-Alias and their short names
  /(^|[\s;&|({])(?:function|filter|workflow)\s+[^\s;&|]/i, // bash `function m`; PowerShell function / filter / workflow
  // KS-S30 (autonomi-RV1 L2): `{` is a boundary only, never part of the name, so a long run of `{` cannot start a match
  // at every `{` and backtrack in quadratic time.
  /(^|[\s;&|({])[^\s;&|(){}<>'"`$=]+\s*\(\s*\)/, // POSIX `m()`, `m ()` (any body: { }, ( ), if …)
  /function:/i, // PowerShell's function drive: Set-Item / New-Item function:m, ${function:m} = { … }
];

/** Queue commands that run the words they are given (heavy -- <cmd>, run): their quoted words may be code. */
const RUNS_WORDS = new Set(['heavy', 'run']);

/**
 * KS-S30 (autonomi-RV1 L1): a line the strict POSIX reading takes in full where every command is a queue call by a
 * literal name, with only literal words, and none runs the words it is given. Such a line defines nothing: an alias,
 * `function` or `m()` would be a command of its own (or outside the strict grammar), so a wrapper word in it is quoted
 * text (`ravenseat note Q-1 "the function m needs --allow-guard"`). Fails closed: any error is false.
 */
function onlyLiteralQueueCalls(text) {
  try {
    const commands = strictCommands(text, process.platform);
    if (!commands || !commands.length) return false;
    return commands.every(({ words }) => {
      if (!words.every(lit)) return false;
      const call = callAt(words.map((x) => x.value), 0);
      return Boolean(call) && !RUNS_WORDS.has(String(call.name ?? ''));
    });
  } catch {
    return false; // error-ignored: fail closed, the wrapper rule reads the line as written
  }
}

/** PLUGIN-PUSH-1: programs that only read, print, or change or make a folder, by their plain name: none runs a file. */
const READS_ONLY = new Set(['cd', 'echo', 'ls', 'cat', 'mkdir', ...INERT_TAIL]);

/**
 * PLUGIN-PUSH-1: is every command of the line a queue call that runs no words of its own, git or one of READS_ONLY, with only
 * literal words and nothing the reading cannot follow? Then a word such as "start" or "source" in it is text, although SC.fullyRead stops at it.
 */
function onlyLiteralCalls(text, read) {
  if (read.unsure.length || read.commands.some((c) => c.opaque || c.built)) return false;
  try {
    const commands = strictCommands(text, process.platform);
    return Boolean(commands?.length) && commands.every(({ words }) => {
      const t = words.map((x) => x.value);
      const call = callAt(t, 0);
      return words.every(lit) && (call ? !RUNS_WORDS.has(String(call.name ?? '')) : SC.commandWord(t[0]) === 'git' || READS_ONLY.has(t[0]));
    });
  } catch {
    return false; // error-ignored: fail closed, the line counts as not read in full
  }
}

/** PLF-29: an alias or a shell function definition, in a line that names the queue CLI and has an override token. */
function aliasWrapsQueue(command) {
  const text = String(command ?? '');
  if (!OVERRIDE_TOKEN.test(text)) return false;
  if (!WRAPPER_DEFS.some((re) => re.test(text))) return false;
  if (!QUEUE_SHAPED_OLD.test(text)) return false;
  return !onlyLiteralQueueCalls(text);
}

/** LOCK-GUARD-1 (owner 17.12 freshness rule): true when the line has a time and is over 30 min old (or in the future). */
function lineIsOld(line, now) {
  const at = line?.at;
  if (!Number.isFinite(at) || !Number.isFinite(now)) return false;
  return now - at > ASSENT_KEEP_MS || at > now + ASSENT_KEEP_MS;
}

/** The one question a merge past a found secret, or turning a source's security check off, needs a yes to; null for any other call. */
function secretAsk(call) {
  if (call?.name === 'issues') return checkOffQuestion(call);
  const [id, ...more] = callIds(call).ids;
  return sendsBranch(call) && allowFlags(call).includes(SECRET_FLAG) && id && !more.length ? secretQuestion(String(id).toUpperCase(), readingOf(call)) : null;
}

/** LOCK-GUARD-1 (owner 17.12 freshness rule): the deny for owner calls whose newest owner line is over 30 min old. */
function ownerLineOldDeny(found, now) {
  const shown = [...new Set(found.map(({ call }) => callShown(call)))].join(', ');
  const mins = Math.max(...found.map(({ at }) => Math.floor((now - at) / 60000)));
  const asks = found.map(({ call }) => secretAsk(call)).filter(Boolean);
  return {
    decision: 'deny', // refusal: owner-line-old
    rule: 'owner-line-old',
    reason:
      `OWNER LINE GUARD: ${shown} runs on the owner's word, and the owner's newest chat line is ${mins} minutes old (over 30). ` +
      `An old line never approves a later step: ask the owner in chat${asks.length ? ` "${asks.join(' ')}"` : ''}, then run the call on their fresh answer.`,
  };
}

/** SEC-EASE-1 (approvals.ownerLine log): the one note line for an owner call that ran on an owner line over 30 min old. */
function ownerLineOldNote(call, at, now) {
  const mins = Math.floor((now - at) / 60000);
  return (
    `OWNER LINE (note): ${callShown(call)} ran on the owner's newest chat line, which is ${mins} minutes old (over 30); ` +
    'tell the owner what ran.'
  );
}

/** The files a call grants: an edit or add by its flags, else `files` (the protected files of a FILE GRANT question). */
function filesOf(call, files = []) {
  const args = splitSaid((call?.args ?? []).map(String)).args.map(String);
  return grantFiles(String(call?.name ?? ''), args) ?? files;
}

/** What a resolve or decide answers, for the question about it: its own choice or answer, else the recommendation. */
function answerShown(call) {
  const args = splitSaid((call?.args ?? []).map(String)).args.map(String);
  const words = (flag) => noteWords(valueOf(args, flag) ?? '', 120).replace(/["`?]/g, "'");
  const [choice, answer, file] = ['--choice', '--answer', '--apply'].map(words);
  if (choice) return `choice ${choice}`; // never its note: an "or" or "not" there would hold the yes
  if (answer) return `the answer '${answer}'`;
  return file ? `the answers in ${file}` : 'the recommendation';
}

/**
 * OWNER-ASK-FIX-1 (owner 26.12: short questions, a plain yes): the question to put in the chat for a held call. It names
 * the task, the files and the step, so the owner's plain yes passes the call (assent.js yesCovers).
 */
function shortAsk(call, ids, files = []) {
  const what = ids.length ? ids.join(' and ') : 'this';
  const name = String(call?.name ?? '');
  const flags = allowFlags(call);
  const upper = (s) => `${s.charAt(0).toUpperCase()}${s.slice(1)}`;
  // An answer that grants files names its choice too: else choiceAsked holds the yes to one that is not recommended.
  const choice = name === 'resolve' && /^choice /.test(answerShown(call)) ? ` with ${answerShown(call)}` : '';
  const secret = secretAsk(call);
  const step = secret ? secret : files.length
    ? `May ${what} change ${files.join(', ')}${choice}?`
    : name === 'resolve' || name === 'decide'
      ? `${what}: go with ${answerShown(call)}?`
      : trustCall(call)
        ? `${upper(trustWords(call))}?`
        : `${upper(name)} ${what}${flags.length ? ` with ${flags.join(' ')}` : ''}?`;
  return `ask the owner in chat: "${step}" (a plain yes or "ja" is what passes)`;
}

/**
 * OWNER-ASK-FIX-1: the deny for a file grant or a merge override whose owner line already gave its one pass (the only
 * calls a spent line stops): one sentence and the short question. A spend that could not be recorded keeps its own text.
 */
function spentDeny(entries, line) {
  if (entries.some((e) => e.why !== SPENT)) return ownerLineSpentDeny(entries, line);
  const asks = entries.map(({ call, ids, files }) => shortAsk(call, ids.map((id) => id.toUpperCase()), files));
  // refusal: owner-line-one-pass
  return {
    decision: 'deny',
    rule: 'owner-line-one-pass',
    reason: `OWNER LINE: this owner line already gave its one pass to this step, so the call did not run and no dialog was raised. If it must run again, ${[...new Set(asks)].join('; ')}.`,
  };
}

/** YES-LIST-1: one word of a printed call, quoted so the shell gives it back unchanged; null when plain quotes cannot. */
function wordShown(word) {
  const w = String(word);
  if (/^[\w./,:=-]+$/.test(w)) return w;
  if (/[`%\r\n]/.test(w)) return null;
  if (!w.includes("'")) return `'${w}'`;
  return /["$\\!]/.test(w) ? null : `"${w}"`;
}

/** YES-LIST-1: the longest call a hold prints whole: the no-dialog hold cuts its text at 900 characters (noDialog.js). */
const WHOLE_CALL_MAX = 550;

/**
 * YES-LIST-1 (FR-273): the whole call to run after a hold, in backticks: its own words, with this --digest in place of its own,
 * and this --owner-said and --reading where it has none. null when it is too long or a word has no plain quoting.
 */
function wholeCall(call, { digest = null, said = null, reading = null } = {}) {
  const s = splitSaid((call?.args ?? []).map(String));
  const own = s.args.map(String);
  const args = digest ? own.filter((x, i) => !/^--digest(?:=|$)/.test(x) && own[i - 1] !== '--digest') : own;
  const quote = s.raw ?? said;
  const read = s.reading ?? reading;
  const words = [NAMES.CLI_NAME, String(call?.name ?? ''), ...args, ...(digest ? ['--digest', digest] : []), ...(quote ? [OWNER_SAID_FLAG, ownerLineKey(quote)] : []), ...(read ? ['--reading', read] : [])].map(wordShown);
  const text = words.join(' ');
  return words.includes(null) || text.length > WHOLE_CALL_MAX ? null : `\`${text}\``;
}

/** YES-LIST-1: the --reading to fill in for these ids; because: the owner's words, which a merge override's reading must quote. */
const readingForm = (ids, because = null) => ids.map((id) => `${String(id).toUpperCase()}: <choice>`).join(', ') + (because ? ` because '${because}'` : '');

/**
 * YES-LIST-1: the end of a hold on an answer file with no usable --digest (why: readApplyFile's cause): the whole call with
 * the digest in it, and a --reading to fill in when neither the owner's line nor the list it answers names every id. ''
 * when the owner must see changed answers first, or when the quote is not the owner's line.
 */
function fileCallText(call, why, line) {
  const digest = /add --digest ([0-9a-f]{12,64})$/.exec(String(why ?? ''))?.[1];
  const raw = splitSaid((call?.args ?? []).map(String)).raw;
  if (!digest || !line || (raw != null && !sameOwnerLine(raw, line.text))) return '';
  const own = (call.args ?? []).map(String);
  const bound = { ...call, args: [...own.filter((x, i) => !/^--digest(?:=|$)/.test(x) && own[i - 1] !== '--digest'), '--digest', digest] };
  const ids = applyFileIds(bound);
  if (!ids) return ''; // the file has another fault, which the next hold names
  const unnamed = readingOf(call) == null && !yesCoversList(line, bound, ids) ? unnamedFileIds(bound, line.text) : [];
  const whole = wholeCall(call, { digest, reading: unnamed.length ? readingForm(ids) : null });
  return whole ? `; if the owner's line says yes to these answers, run this whole call: ${whole}` : '';
}

/**
 * YES-LIST-1 (FR-273): the deny for owner calls held only because a newer message from the owner is not read yet. Their line
 * before it is known, but the new one may take it back, so nothing passes. Nobody is asked anything: the session reads
 * the message and runs the same call. waits: { text } (transcript.js readAnswer). entries: [{ call, waits }].
 */
function ownerLineWaitsDeny(entries) {
  const shown = [...new Set(entries.map(({ call }) => callShown(call)))].join(', ');
  const next = entries.map(({ call, waits }) => {
    const ids = applyFileIds(call) ?? callIds(call).ids;
    const digest = /add --digest ([0-9a-f]{12,64})$/.exec(readApplyFile(call).why ?? '')?.[1] ?? null;
    const said = ownerLineKey(waits.text);
    const all = digest ? (applyFileIds({ ...call, args: [...(call.args ?? []), '--digest', digest] }) ?? ids) : ids;
    const whole = said ? wholeCall(call, { digest, said, reading: all.length ? readingForm(all, said.includes("'") ? null : said) : null }) : null;
    return whole ? `run this whole call: ${whole}` : `run ${callShown(call)} again with the owner's line for it in ${OWNER_SAID_FLAG} and a --reading`;
  });
  // refusal: owner-line-one-pass
  return {
    decision: 'deny',
    rule: 'owner-line-one-pass',
    reason:
      `OWNER LINE: a newer message from the owner is not read yet, and it may take their line before it back, so ${shown} did not run. Do not put the question to the owner again. ` +
      `Read the new message first (it comes in with the next tool result, or when this turn ends). If it takes nothing back, ${[...new Set(next)].join('; then ')}.`,
  };
}

/**
 * DIALOG-ZERO-1 (owner 18.12, "no dialogs"): what an owner call that asks with approvals.ask off lacks for a pass on the
 * owner's line, first in the ask's reason, so the no-dialog deny NO-DIALOG-1 makes of it (lib/noDialog.js held, the
 * default) names it. why: 'alone' (a neighbour not known safe; names), 'noline', 'old', 'trust', 'byhand', 'spent',
 * 'grant' (a protected-file grant the line does not name), 'unconfirmed'. OWNER-LINE-PLAIN-1, the real cause first:
 * 'file' (names: readApplyFile's why), 'quote' (the --owner-said is not the owner's), 'part' (names: its text;
 * only with approvals.ownerLine ask, else ownerLinePartDeny), 'quotes' (saidNeedsSingleQuotes), 'ids' (the ids cannot be
 * read), 'unnamed' (names: the ids of the bound file no line or reading names), 'verb'. SHORT-YES-ANY-1: line, the owner
 * line it quotes, gives 'unnamed' and 'unconfirmed' a ready --reading (readyStep). Never throws.
 */
function ownerMissingText(call, why, names = [], line = null, files = []) {
  let ids = [];
  try {
    const c = callIds(call);
    ids = (applyFileIds(call) ?? (c.unreadable ? [] : c.ids)).map((id) => String(id).toUpperCase());
  } catch {
    ids = []; // error-ignored: the reason keeps the placeholder
  }
  const shown = callShown(call);
  const what = ids.length ? ids.join(', ') : 'what it acts on';
  const ready = readyStep(call, line);
  const ask = shortAsk(call, ids, files);
  const other = otherCommands(line?.text, call);
  const beside = other.length ? `the owner's line that names ${what} also holds another command word (${other.join(', ')})` : null;
  // PL-FINDING-346: a held grant prints the whole call with a --reading that names its ids and its files, so it passes as
  // printed. A long line or word a shell may change is left for the caller to quote.
  let grantReady = '';
  if (ready && ids.length && files.length) {
    const flag = `--reading "${ids.map((id) => `${id}: yes`).join(', ')}, files ${files.join(', ')}"`;
    const said = quoteFolded(ownerLineKey(line?.text));
    const words = splitSaid((call?.args ?? []).map(String)).args.map(String);
    const plain = said.length <= 120 && !/["`$\\%]|^@/.test(said) && words.every((w) => /^[\w./,:=@-]+$/.test(w));
    const run = plain ? `run ${NAMES.CLI_NAME} ${[call.name, ...words].join(' ')} ${OWNER_SAID_FLAG} "${said}" ${flag}` : `add ${flag}`;
    grantReady = `only if the owner's line says yes to this call, ${run}. Else `;
  }
  const fix = {
    alone: `run the owner call alone on its own line: ${[...new Set(names)].join(', ') || 'a queue call'} beside it is not known safe`,
    noline: `no owner chat line is known: ${ask}, then run it with their answer in ${OWNER_SAID_FLAG}`,
    old: `the owner's newest chat line is over 30 minutes old: ${ask}`,
    trust: `a trust-setting call passes only on the owner's own answer to a question that names it (never on --reading): ${ask}`,
    file: `${names[0]}${why === 'file' ? fileCallText(call, names[0], line) : ''}`,
    quote: `its --owner-said is not one of the owner's whole chat lines of the last 30 minutes: quote the line word for word, all of it${secretAsk(call) ? `. If it is no yes to this, ${ask}` : ''}`,
    part: names[0],
    quotes: `${SINGLE_QUOTES_WHY}: ${SINGLE_QUOTES_FIX}`,
    ids: 'the guard cannot read which questions it answers: give them as one literal list, --ids "Q-1,Q-2"',
    unnamed: `neither the owner's line nor a --reading names ${names.join(', ')}: ${ready ?? `add --reading "${names.map((id) => `${id}: <choice>`).join(', ')}"`}`,
    verb: `the owner's line has another command word beside the ids: add --reading "${ids.map((id) => `${id}: <choice>`).join(', ')}"`,
    spent: `the owner's line already gave its one pass: ${ask}`,
    byhand: 'it is no call an owner line can pass: the owner runs it in their own terminal',
    grant: `it grants a protected file, and ${beside ?? `no owner line of the last 30 minutes names ${what} and every file it grants`}: ${grantReady}${ask}`,
    unconfirmed: `${beside ?? `no owner line of the last 30 minutes names ${what}`}, and its --reading does not cover it: ${ready ? `${ready}. Else` : `add --reading "<ID>: <choice> because '<the owner's words>'" or`} ${ask}`,
  }[why];
  return `OWNER LINE: the guard cannot confirm ${shown} on the owner's chat line: ${fix}.`;
}

/**
 * OWNER-LINE-PLAIN-1: the owner's or the reading's words for a note: folded, secret-looking values redacted, cut at max.
 * r3: redacted as written first, then folded, so a secret value is matched before any character of it changes.
 */
function noteWords(text, max = 600) {
  try {
    const { redact } = require('../askBundle.js');
    const flat = redact(ownerLineKey(redact(String(text ?? '')).text)).text;
    return flat.length > max ? `${flat.slice(0, max)}...` : flat;
  } catch {
    return '[not shown]'; // error-ignored: no raw text when the redaction fails
  }
}

/**
 * OWNER-LINE-PLAIN-1 r2: the owner's whole message for a hold or a note, printed so it can be quoted back in double
 * quotes (`"` and the backtick as ', which sameOwnerLine folds). r3: a message with a `$`, a `\` or a leading `@`, which a
 * shell may change there, is printed for single quotes, its quote marks left out (folded too). A message over max or with
 * a secret-looking value is not printed (a cut or redacted copy would not count): the text says where to read it.
 */
function wholeMessageText(line, max = 600) {
  const text = ownerLineKey(line?.text);
  const plain = (s) => s.replace(/["`]/g, "'");
  const single = /[$\\]|^@/.test(text) || quoteFolded(text).startsWith('@');
  const why = 'in single quotes, its own quote marks left out, because it holds a $, a \\ or a leading @';
  if (noteWords(line?.text, max) === text) return single ? `The whole message (quote it ${why}): '${quoteFolded(text)}'` : `The whole message: "${plain(text)}"`;
  const at = Number.isFinite(line?.at) ? ` of ${new Date(line.at).toISOString().slice(11, 16)} UTC` : '';
  return `The whole message is too long or too private to print here: read all of it in this session's chat, the owner's message${at} that starts "${plain(noteWords(line?.text, 80))}"${single ? ` (quote it ${why})` : ''}`;
}

/** OWNER-LINE-PLAIN-1 r3: what is wrong with a quotesPart quote. */
const PART_WHY = "only a part of the owner's message, and only the whole message counts (the rest may hold a no, a question or a condition)";
/** OWNER-LINE-PLAIN-1 r3 (owner 22.12): the next step after it. The message may be a no, so it is read before any new run. */
const PART_NEXT =
  'Read the whole message. Run the same call again with all of it, word for word, only if it says yes to this call, and follow any condition in it; if it is a no, a question or about something else, do not run it';

/**
 * OWNER-LINE-PLAIN-1 r2 (owner 22.12: a part of the owner's message is no quote of it): the deny for an owner call that
 * would ask only because its --owner-said is a part of the owner's message. The orchestrator can read the message and
 * mend the quote itself, so the text hands it back and asks nobody anything. parts: [{ call, line }].
 */
function ownerLinePartDeny(parts) {
  const shown = [...new Set(parts.map(({ call }) => callShown(call)))].join(', ');
  const whole = [...new Set(parts.map(({ line }) => wholeMessageText(line)))].join('. ');
  const asks = parts.map(({ call }) => secretAsk(call)).filter(Boolean);
  // refusal: owner-line-one-pass
  return {
    decision: 'deny',
    rule: 'owner-line-one-pass',
    reason: `OWNER LINE: the --owner-said of ${shown} is ${PART_WHY}, so the call did not run. ${whole}. ${PART_NEXT}.${asks.length ? ` Only a plain yes passes this step; if it is none, ask the owner in chat "${asks.join(' ')}"` : ''}`,
  };
}

/** OWNER-LINE-PLAIN-1 r1: each id of the bound file with its answer, for the note (queueDecisions.js answerSummary). */
function fileAnswers(call) {
  try {
    // Redacted before answerSummary cuts it, so a cut never splits a secret past the redaction.
    const entries = readApplyFile(call).entries.map((e) => ({ ...e, answer: noteWords(e.answer) }));
    return require('../queueDecisions.js').answerSummary(entries, { max: 40 });
  } catch {
    return '[not shown]'; // error-ignored: the note still shows the owner's line and the reading
  }
}

/** OWNER-LINE-PLAIN-1: a reader of "the queue has a question with this id", each id looked up once per command. */
function knownIdReader(questionOf) {
  const seen = new Map();
  return (id) => {
    if (typeof questionOf !== 'function') return false;
    const key = String(id).toLowerCase();
    if (!seen.has(key)) seen.set(key, questionOf(key) != null);
    return seen.get(key);
  };
}

/**
 * DECIDE-APPLY-NODIALOG-1: does the shell that runs the line see a --by / --set-by owner flag as a flag? commandList
 * reads a line several ways (fail closed), and the reading without backslash escapes splits a JSON value at its `\"`,
 * so owner words inside the value look like flags there. Only the readings of the running shell count (kinds: 'posix'
 * for the Bash tool, 'ps' for the PowerShell tool); with the tool not known, any shell that sees one counts. A shell with no
 * reading of its own, or readings without kinds, counts as seeing it (fail closed). Pure.
 * @param {{ readings?: object[][], kinds?: string[] }} read @param {string} [tool]
 */
function ownerFlagSeen(read, tool) {
  const lists = read?.readings;
  const kinds = read?.kinds;
  if (!Array.isArray(lists) || !Array.isArray(kinds) || kinds.length !== lists.length) return true;
  const shells = tool === 'Bash' ? ['posix'] : tool === 'PowerShell' ? ['ps'] : ['posix', 'ps'];
  const hasOwnerFlag = (list) =>
    list.some((x) => {
      const q = x && Array.isArray(x.t) ? callAt(x.t, x.i0) : null;
      return Boolean(q) && ownerFlagOf((q.args ?? []).map(String)) != null;
    });
  const sees = (sh) => {
    const own = lists.filter((_, i) => kinds[i] === sh || kinds[i] === 'both');
    return own.length === 0 || own.some(hasOwnerFlag);
  };
  // AUDIT-1812E-HOTFIX-1: with the tool not known, any shell that sees the flag counts (fail closed).
  return shells.some(sees);
}

/** findingOf's answer for a rewritten line that still has something unread: judge the line as written instead. */
const UNREAD = Symbol('unread');

/** overrideFinding for one line as given; cleanOnly: return UNREAD instead of reading a line with an unread part. */
function findingOf(
  command,
  {
    boardPort = 2000,
    tipOf,
    outboundPreview,
    answersOf,
    opsOf,
    outboundOnly = false,
    queueWork = false,
    ownerLine = null,
    ownerWaits = null,
    ownerSpend = null,
    ownerLineMode = undefined,
    spent = new Map(),
    protectedPaths = [],
    protectedGrantDialog = 'on',
    ownerAssent = undefined,
    ownerRecord = null,
    now = Date.now(),
    onChatApply = null,
    questionOf = null,
    taskOf = null,
    decideList = null,
    tool = undefined,
    pluginMay = () => [],
    sameProject = () => false,
    deliver = 'local',
  } = {},
  cleanOnly = false,
) {
  const oldCalls = [];
  const spentCalls = []; // OWNER-SPENT-DENY-1
  const lateCalls = []; // OWNER-SPENT-DECIDE-1
  const wordDenies = []; // OWNER-SPENT-DECIDE-1 (H4W)
  const unreadCalls = []; // FIX-APPROVAL-IDS-1 (H10)
  const flagDenies = []; // OWNER-GUARD-NODIALOG-1
  const partCalls = []; // OWNER-LINE-PLAIN-1 r2: calls that quote only a part of the owner's line
  const waitCalls = []; // YES-LIST-1: calls held only because a newer owner message is not read yet
  const missing = []; // DIALOG-ZERO-1: what each asking owner call lacks for a pass on the owner line
  let spentLine = null;
  // RATCHET-YES-1 (FR-262): a lone queue call of the Bash tool is read as bash alone, as the push guard reads it (pushGuard.js
  // bashTool): PowerShell ends a quote at '\'', so a --reading that quotes the owner's line that way lost its words.
  const read = SC.commandList(String(command ?? ''), 0, { bash: tool === 'Bash' && globalThis.RAVENSEAT_HOOK_LIBRARY !== true });
  const grantDialog = grantDialogOn(protectedGrantDialog);
  const loose = assentMode(ownerAssent) === 'loose';
  let grantNote = false;
  const texts = [];
  let rule = null;
  const groups = groupsOf(queueWork);
  const via = new Set();
  const memo = { done: false, value: null };
  /** YES-LIST-1: the unread owner message that hides the owner's line ({ text }), or null; the line is read first, once. */
  const waitsNow = () => (ownerLineFrom(ownerLine, memo) == null && typeof ownerWaits === 'function' ? ownerWaits() : null);
  const used = new Set();
  let passed = 0;
  let lineOnlyPassed = false;
  let chatAll = true; // PHONE-PATH-1: every asking call has the chat path (chatCall)
  const passedCalls = [];
  // r5-r7 (security M1/H1): does the line hold a queue call beside this one that is not known safe (unsafeNeighbour)?
  // Judged within each shell reading that holds the call, so the same command read two ways (OWNER-LINE-LLM-1 r3 P0-4)
  // is no neighbor of itself.
  const readingLists = Array.isArray(read.readings) && read.readings.length ? read.readings : [read.commands];
  // DIALOG-ZERO-1: the names of the unsafe neighbours, for the reason's missing part (ownerMissingText).
  const unsafeNames = (entry) =>
    (readingLists.some((r) => r.includes(entry)) ? readingLists.filter((r) => r.includes(entry)) : [read.commands]).flatMap((r) =>
      r.flatMap((x) => {
        if (x === entry) return [];
        const q = callAt(x.t, x.i0);
        if (!q) return [];
        // The raw words after the CLI name: queueCall reads a leading flag as `help` and drops it (r6, LOCK-GUARD-2).
        const args = (q.args ?? []).length;
        return unsafeNeighbour(x.t.slice(Math.max(0, x.t.length - args - 1))) ? [String(q.name ?? 'a queue call')] : [];
      }),
    );
  const unsafeBeside = (entry) => unsafeNames(entry).length > 0;
  const knownId = knownIdReader(questionOf); // OWNER-LINE-PLAIN-1
  let ownerSeen = null; // DECIDE-APPLY-NODIALOG-1: ownerFlagSeen, read once per line
  // PLUGIN-ASK-1: the calls outside the text cat or git commit gets (withoutDataText); null when the line has no such text.
  const outside = withoutDataText(String(command ?? ''), read).read;
  const realCalls = outside === read ? null : new Set(outside.commands.map((c) => JSON.stringify(c.t)));
  for (const c of read.commands) {
    // PLUGIN-PUSH-1 (owner 23.12): asks whatever approvals.ask says, and passes on the owner's line as the other owner steps.
    const elsewhere = callAt(c.t, c.i0) != null && runsElsewhere(c, read, String(command ?? ''), { tool, sameProject });
    const inText = realCalls != null && !realCalls.has(JSON.stringify(c.t));
    const power = inText ? null : powerCallAt(c.t, c.i0, String(command ?? ''), elsewhere ? heldUnknown : pluginMay);
    if (power) {
      power.elsewhere = elsewhere;
      const yes = !outboundOnly
        ? { why: 'approvals.ask is on, so the owner answers here' }
        : unsafeBeside(c)
          ? { why: 'run it alone on its own line' }
          : powerYes(power, ownerLineFrom(ownerLine, memo), now);
      if (yes.line) {
        passed += 1;
        lineOnlyPassed = true;
        passedCalls.push({ key: null, t: JSON.stringify(c.t), ck: callKey(power.call) });
        const note = powerNote(power, yes);
        if (note) ownerLineNote(note);
        continue;
      }
      chatAll = false;
      rule = rule ?? 'plugin-power';
      texts.push(powerText(power, yes.why));
      continue;
    }
    const call = callAt(c.t, c.i0);
    let o = call ? overrideOf(call) : null;
    if (o?.rule === 'override-by-owner' && !(ownerSeen ??= ownerFlagSeen(read, tool))) o = overrideOf(call, { ownerFlag: false });
    if (!o) continue;
    // PUSH-FRICTION-1 (P1-5): the line the call was read from, so a single-quoted word is read as the literal it is.
    call.line = String(command ?? '');
    call.knownId = knownId; // OWNER-LINE-PLAIN-1: ids are read as the queue wrote them (ownerLine.js queueKnows)
    call.deliver = elsewhere ? null : deliver; // the merge of another project may send its branch
    const secret = !inText && secretCall(call, o);
    const alone = secret && flagOwnerCall(call, o) && callIds(call).ids.length === 1 && !unsafeBeside(c);
    // No code: the merge itself would refuse, after the owner's one yes was used up here.
    if (secret && (!alone || secretCodes(readingOf(call)).length !== 1)) {
      flagDenies.push(ownerFlagLineDeny(call, alone ? 'nocode' : 'alone'));
      continue;
    }
    if ((outboundOnly || secret) && !ALWAYS_RULES.has(o.rule)) {
      const covering = keptRule(o, call) ? coveringGroup(call.name, groups) : null;
      const group = covering ?? (o.rule === 'override-by-owner' || recommendedOwnerCall(call, o) ? answerGroup(call.name, groups) : null);
      if (!group && !secret) continue;
      const dialogMode = modeOf(ownerLineMode) === 'ask' && !secret;
      // LOCK-GUARD-1 (owner 17.12, item 3): an owner call with no --owner-said is read as if it quoted the owner's newest
      // chat line (autoSaid); the hook takes the line itself and records it with the call (recordAutoSaid, a note).
      const ownerCall = OWNER_ANSWER_COMMANDS.has(String(call.name ?? ''));
      const hasSaid = (call.args ?? []).some((x) => String(x).startsWith(OWNER_SAID_FLAG));
      // SEC-EASE-1: decide --apply-recommended with one literal --ids list and no --by is read the same way (FR-136).
      // Not issues: the command takes no line from here, so the owner's one yes would be used up on a refusal.
      const autoSaid = ownerCall && call.name !== 'issues' && !hasSaid && (o.rule === 'override-by-owner' || recommendedOwnerCall(call, o));
      const mayPass = ownerCall && (hasSaid || autoSaid);
      const newest = mayPass ? ownerLineFrom(ownerLine, memo) : null;
      const said = (text) => (autoSaid ? { ...call, args: [...(call.args ?? []), OWNER_SAID_FLAG, text] } : call);
      // LOCK-GUARD-1 r4 (security M1, M2): a bulk decide and a protected grant (edit/add, or a resolve whose question
      // grants protected files) never take the note branch below: they keep the one dialog.
      const isBulk = String(call.name ?? '') === 'decide' && bulkDecideBlocked((call.args ?? []).map(String));
      const qFiles = grantDialog ? questionGrantFiles(call, protectedPaths, questionOf, decideList) : [];
      // r5-r7 (security M1/H1, one rule for the class): the guard reads queue.json once, before the line runs, so an
      // owner answer call next to a queue call not known safe (SAME_LINE_SAFE; any --file input, an unknown or unreadable
      // call) keeps the one dialog.
      const mixed = ownerCall && unsafeBeside(c);
      const trusted = trustCall(call);
      const checkOff = trusted && call.name === 'issues'; // passes once, on the owner's newest line only
      // OWNER-GUARD-NODIALOG-1 (FR-91): a merge --allow-guard / --allow-unreviewed passes on the owner's fresh line,
      // once per line and call; otherwise it is a deny with a pointer, never the dialog and never a pass on a note.
      const flagCall = flagOwnerCall(call, o);
      const isGrant = protectedGrant(call, protectedPaths) || qFiles.length > 0 || mixed;
      // FIX-APPROVAL-IDS-1 (H10, acceptance 1): an answer call whose question ids the guard cannot read, or that would
      // apply none (answerIds null), never passes on an owner line: the FILE GRANT check, lateQuestions and the
      // once-per-id spend all read those ids.
      const unread = ownerCall && answerIds(call, decideList) === null;
      // LOCK-GUARD-1 (owner 17.12 freshness rule): an owner call whose newest owner line is over 30 min old is denied
      // (an old "ok" never approves a later step). A protected-file grant keeps its dialog; a line with no time passes on.
      // SEC-EASE-1 (approvals.ownerLine log): the old line is a warning line and the call runs; strict keeps the deny.
      const logMode = modeOf(ownerLineMode) === 'log';
      // SEC-EASE-1 review M3: in log a bulk decide and a trust-setting call on an old line pass on no line (where strict
      // denied them): they keep the one dialog.
      const oldKeep = logMode && mayPass && !!newest && lineIsOld(newest, now) && (isBulk || trusted);
      if (mayPass && newest && lineIsOld(newest, now) && !isGrant && (!logMode || flagCall)) {
        oldCalls.push({ call, at: newest.at });
        continue;
      }
      if (mayPass && newest && lineIsOld(newest, now) && !isGrant && logMode && !isBulk && !trustCall(call) && !flagCall && !unread) {
        passed += 1;
        passedCalls.push({ key: variantKey(call), t: JSON.stringify(c.t), ck: callKey(call) });
        if (!covering) lineOnlyPassed = true;
        if (hasSaid) unverifiedSaidRecord(ownerRecord, call);
        else autoSaidRecord(ownerRecord, call, newest);
        ownerLineNote(ownerLineOldNote(call, newest.at, now));
        continue;
      }
      // FIX-APPROVAL-IDS-1 (M5): an older line keeps its own time, so lateQuestions judges it by when it was said.
      const asLine = (e) => ({
        text: e.text,
        key: e.key,
        ...(e.asked ? { asked: e.asked } : {}),
        ...(Number.isFinite(e.at) ? { at: e.at } : {}),
        loose: { asked: e.looseAsked ?? null },
      });
      let line = null;
      let cur = call;
      let matches = false;
      let byLine = false;
      let byReading = false;
      // A quote of a real owner line (any of the window) that does not name the call: the --reading fix, not a stale note.
      let quotedReal = false;
      // LOCK-GUARD-1 (item 2): a line that names the call, or the call's --reading, passes on ANY owner line of the last
      // 30 minutes (the newest, then the older ones ownerAnswerOf keeps), in either assent mode: a later "ok" or a
      // follow-up question does not make it stale. The model states its reading; the owner's words are logged with it.
      // OWNER-ASK-FIX-1 (FR-216): a several-line answer counts per line, so one whole line of it is a quote of the owner too.
      // SECRET-YES-1: for a secret only the newest line, whole: a newer word of the owner always ends an older yes.
      const whole = newest ? [newest, ...(secret || checkOff ? [] : (newest.loose?.earlier ?? []).map(asLine))] : [];
      const cands = secret || checkOff ? whole : whole.flatMap((x) => [x, ...answerLines(x.text).map((text) => ({ text, key: x.key, ...(Number.isFinite(x.at) ? { at: x.at } : {}) }))]);
      // OWNER-LINE-PLAIN-1 r2: the owner line the --owner-said quotes whole, else a fresh one it quotes only a part of.
      const raw = hasSaid ? splitSaid((call.args ?? []).map(String)).raw : null;
      const quotedLine = cands.find((x) => sameOwnerLine(raw, x.text)) ?? null;
      const partLine = quotedLine || lineIsOld(newest, now) ? null : (cands.find((x) => quotesPart(raw, x.text)) ?? null);
      const needsQuotes = quotedLine != null && saidNeedsSingleQuotes(call, raw);
      for (const cand of cands) {
        const c2 = said(cand.text);
        if (!recordedOwnerAnswer(c2, o, cand.text, protectedPaths, grantDialog)) continue;
        quotedReal = true;
        if (secret) continue; // only a plain yes to its question passes it (yesCovers below)
        const named = lineNamesCall(cand.text, c2);
        // r7 (security H2): a trust-setting call passes only on the owner's own line, never on the --reading.
        if (!named && (trusted || !readingCovers(c2))) continue;
        // READING-BIND-1 (review H4): a merge override passes on a reading only when it names the merge's task ids and
        // quotes words that occur in this owner line; any reading on an unrelated line never stands in for the id.
        if (!named && flagCall) {
          const ids = callIds(c2);
          if (ids.unreadable || !readingBindsLine(readingOf(c2), cand.text, ids.ids)) continue;
        }
        [line, cur, matches, byLine, byReading] = [cand === newest ? newest : cand, c2, true, named, !named];
        break;
      }
      if (!matches && newest) {
        line = newest;
        cur = said(newest.text);
        matches = recordedOwnerAnswer(cur, o, line.text, protectedPaths, grantDialog);
        // LANG-WORDS-1: no older line for a bare assent: every older line has a newer owner message after it.
      }
      // OWNER-ASK-FIX-1 (owner 26.12): a short yes covers each question just asked once, a file grant whose question named
      // the task and the file too (yesCovers). Every hold below stands (old, late, unread, mixed); a bulk answer file never.
      const answered = ownerCall ? answerIds(call, decideList) : null;
      const yesIds = (answered?.length ? answered : callIds(call).ids).map((id) => String(id).toLowerCase());
      const files = filesOf(call, qFiles);
      const itsChoice = String(call.name ?? '') !== 'resolve' || typeof questionOf !== 'function' || choiceAsked(newest, call, questionOf(yesIds[0]));
      // MERGE-YES-PLAIN-1 (FR-268): the merge guard's own stop of this merge, so a plain question about it needs no flag.
      const stop = flagCall && !secret && newest && !byLine && !byReading ? guardStop(call, newest, { taskOf, tipOf }) : null;
      const stopped = stop?.open === true;
      const onNewest =
        (loose || secret || checkOff) && itsChoice && !byLine && newest != null && !lineIsOld(newest, now) &&
        (autoSaid || sameOwnerLine(raw, newest.text) || answerLines(newest.text).some((l) => sameOwnerLine(raw, l))) &&
        lineOwnerCall(said(newest.text), o, protectedPaths, false);
      const byYes = onNewest && !isBulk && yesCovers(newest, call, { ids: yesIds, files, trusted, stopped });
      if (byYes) [line, cur, matches, byReading] = [newest, said(newest.text), true, false];
      // YES-LIST-1 (FR-273): a plain yes to the newest numbered list of proposals covers the ids that list named, in an answer
      // file too (bound by its --digest). Never a file grant or a trust setting: those need a question that names them.
      const byList = onNewest && !byYes && !byReading && !trusted && !files.length && answered?.length > 0 && yesCoversList(newest, call, yesIds);
      if (byList) [line, cur, matches] = [newest, said(newest.text), true];
      // OWNER-SPENT-DECIDE-1 (orchestrator 18.12, the owner's one-line answers): a line answers only questions asked
      // before it; an answer (resolve or decide) to a question registered after the line is a deny, never a dialog.
      // OWNER-LATE-Q-1: a line that, or whose asked question, names the late id or its task still answers it. An older
      // line of the window without a time of its own is judged by the newest line's time. That is the lenient reading (it
      // was said earlier still, so a question asked in between is not seen as late); transcript.js gives every older line
      // its own time, so it is only reached by a transcript row without a timestamp.
      const lateLine = line && !Number.isFinite(line.at) && Number.isFinite(newest?.at) ? { ...line, at: newest.at } : line;
      const late = line && modeOf(ownerLineMode) !== 'ask' ? lateQuestions(call, lateLine, questionOf, decideList) : [];
      if (late.length) {
        lateCalls.push({ call, late });
        continue;
      }
      // FIX-APPROVAL-IDS-1 (H10): unread ids on a call the line could pass are a deny, never a dialog; a call the line
      // never passes (a bulk decide: an unbound --apply file, several --ids; no --by owner) keeps its one dialog as
      // before, and so does approvals.ownerLine ask. None of them ever passes (named and the note branch check unread).
      if (unread && line && !isBulk && modeOf(ownerLineMode) !== 'ask' && lineOwnerCall(cur, o, protectedPaths, grantDialog)) {
        unreadCalls.push(call);
        continue;
      }
      // HF-FLOW-C: a bare assent names the ids of the question it answers (assentNamesCall). It passes ONE call: its
      // spend key is the owner message alone, so a second call on the same "yes" is spent.
      // OWNER-ASK-FIX-1: with loose, yesCovers alone reads a short yes to a merge override (its flag, its advice).
      const short = matches && itsChoice && !byYes && !byList && !byLine && !byReading && !((loose || secret) && flagCall);
      const byAssent = short && assentNamesCall(line, call, { stopped });
      // OWNER-YES-1 (loose): a short assent covers every id the question part named, one call per command and id set.
      const byLoose = loose && short && !byAssent && looseAssentNamesCall(line, call);
      // r4 (security M2): a resolve that grants protected files passes only on a line (or reading) naming its id and files.
      const qBlocked = qFiles.length > 0 && !byYes && !(line && questionGrantMarked(call, qFiles, line.text));
      const named = !oldKeep && !qBlocked && !mixed && !unread && (byYes || byList || byLine || byAssent || (!trusted && (byReading || byLoose)));
      const looseKey = () => {
        const c = callIds(call);
        return `${line.key}\u0000assent\u0000${c.name}\u0000${[...c.ids].sort().join(',')}`;
      };
      // r3 (M1): a protected grant spends the line once per task (line + task ids), whatever files it names.
      const grantKey = () => `${line.key}\u0000grant\u0000${[...callIds(call).ids].sort().join(',')}`;
      const key = !line
        ? null
        : byAssent
          ? `${line.key}\u0000assent`
          : byLoose || secret || checkOff || (byYes && !isGrant)
            ? looseKey() // for a secret too: one owner line sends one commit, whatever else the call or its --reading says
            : isGrant
              ? // Two questions of one round may grant one task two files, so a short yes spends per task and files.
                `${grantKey()}${byYes ? `\u0000${[...files].sort().join(',')}` : ''}`
              : `${line.key}\u0000${callKey(call)}`;
      // OWNER-SPENT-DECIDE-1: a FILE GRANT answer (resolve or decide alike) spends the line once per question id.
      const keys = line ? spendKeys(qFiles.length ? call : null, line.key, key) : [key];
      const pass = (note) => {
        passed += 1;
        passedCalls.push({ key: variantKey(call), t: JSON.stringify(c.t), ck: callKey(call) });
        // OWNER-GUARD-NODIALOG-1: a passed merge override is the guard's explicit allow on a bare line (no prompt).
        if (!covering || flagCall) lineOnlyPassed = true;
        if (autoSaid && line) autoSaidRecord(ownerRecord, call, line);
        if (note) ownerLineNote(note);
        // OWNER-LINE-PLAIN-1: an answer file that ran on the reading is shown to the owner with that reading.
        if (byReading && line && applyFileIds(call))
          ownerLineNote(`OWNER LINE (note): ${callShown(call)} --apply ran on the owner's line "${noteWords(line.text)}", read as: ${noteWords(readingOf(call))}. The file holds ${fileAnswers(call)}. Show the owner this reading and these answers; where they differ, the file is what ran.`);
        if (byList && applyFileIds(call))
          ownerLineNote(`OWNER LINE (note): ${callShown(call)} --apply ran on the owner's line "${noteWords(line.text)}", a yes to your numbered list. The file holds ${fileAnswers(call)}. Show the owner these answers; where they differ from the list, the file is what ran.`);
      };
      // DECIDE-ZERO-REFUND-2: a decide's spend leaves a one-use receipt (its callKey), so a decide that applies nothing
      // gives the line back (cli/decide.mjs).
      // FR-217: a file grant's too, so an edit that adds nothing gives it back (cli/taskEdit.mjs).
      const receipt = String(call.name ?? '').toLowerCase() === 'decide' || (isGrant && String(call.name ?? '') === 'edit') ? callKey(call) : null;
      if (named && !keys.some((k) => used.has(k)) && spendAll(ownerSpend, keys, spent, receipt)) {
        for (const k of keys) used.add(k);
        pass(null);
        continue;
      }
      // LOCK-GUARD-1 (item 2, owner 17.12 freshness rule): a fresh line has no one-use rule for local reversible queue
      // calls: the same call on the same owner line runs again, silently (git push keeps its own one use in lib/pushGuard.js).
      if (named && line && !isGrant && !flagCall && !checkOff) {
        pass(null);
        continue;
      }
      // OWNER-SPENT-DENY-1 (FR-90, owner 17.12 NO-DIALOG-1): the line named the call but already gave its one pass (a
      // spent record, or the EEXIST loser of a parallel call), and the call would keep a dialog: a deny that names one
      // batched decide instead. It never passes. approvals.ownerLine ask keeps the dialog the owner chose. r1 (gap M2):
      // a second call on a key an earlier call of the same command took (used) is spent too. A spend that could not be
      // recorded is a deny that says so (spendWhy).
      const spentWhy = !line ? null : keysSpentWhy(spent, used, keys);
      if (named && line && spentWhy && !dialogMode) {
        spentCalls.push({ call, why: spentWhy, ids: yesIds, files });
        spentLine = spentLine ?? line;
        continue;
      }
      // OWNER-SPENT-DECIDE-1 (H4W, the owner's choice: no new dialog): a FILE GRANT decide by decide's own words whose
      // line or reading does not name every id and file is a deny naming them; a literal-id grant keeps its one dialog.
      if (qBlocked && line && !mixed && wordGrant(call) && modeOf(ownerLineMode) !== 'ask') {
        wordDenies.push(wordGrantDeny(call, qFiles));
        continue;
      }
      // OWNER-LINE-PLAIN-1 r2: a merge override on a part of the owner's line: run it again on the whole line.
      if (flagCall && partLine && !mixed && !dialogMode) {
        partCalls.push({ call, line: partLine });
        continue;
      }
      // OWNER-GUARD-NODIALOG-1: no line passes the merge override (no --owner-said, no owner line, a quote that is none
      // of the owner's lines, a line that does not name the task): a deny with a pointer. A mixed line keeps its dialog,
      // and so does approvals.ownerLine ask.
      if (flagCall && !mixed && !dialogMode) {
        const why = !hasSaid ? 'missing' : !line ? 'noline' : needsQuotes ? 'quotes' : !matches && !quotedReal ? 'stale' : 'unnamed';
        // SHORT-YES-ANY-1: with no --owner-said the owner's fresh line is read for the text only (the ready flags), never for a pass.
        const known = quotedLine ?? newest ?? (hasSaid ? null : ownerLineFrom(ownerLine, memo));
        if (!known && waitsNow()) {
          waitCalls.push({ call, waits: waitsNow() });
          continue;
        }
        // A short yes to a known question: the refusal says what the question lacked.
        const lack = why === 'unnamed' && matches && line === newest ? mergeYesLack(newest, call, { stopWhy: stop?.why, short: !loose && !secret }) : null;
        flagDenies.push(ownerFlagLineDeny(call, why, lineIsOld(known, now) ? null : known, lack));
        continue;
      }
      // OWNER-LINE-3: a line owner call that the line cannot pass (strict, the default); approvals.ownerLine ask keeps
      // the dialog below. LOCK-GUARD-1 (owner and orchestrator 17.12: an owner-line deny aimed at the main session is a
      // lock; only the irreversible may refuse): a stale, spent or unnamed call runs with a note that names it; no line at
      // all, every protected-file grant (isGrant) and every bulk decide (isBulk, r4 security M1: also a digest-bound
      // --apply whose ids the line does not name) keep the one dialog, and so does an ask-<n>.
      // r6 (item 3): a trust-setting call (trustCall) keeps the dialog too.
      if (mayPass && modeOf(ownerLineMode) !== 'ask' && line && !isGrant && !isBulk && !unread && !trustCall(call) && lineOwnerCall(cur, o, protectedPaths, grantDialog)) {
        // SHORT-YES-ANY-1: a call with no --owner-said quotes nothing, so a newest line of only punctuation is not its fault.
        const why = hasSaid && !matches && !quotedReal ? 'stale' : !named ? (readingOf(call) != null ? 'readingshort' : 'unnamed') : 'spent';
        // r4 (security M3): an --owner-said that is none of the owner's lines is recorded as unverified.
        if (why === 'stale') unverifiedSaidRecord(ownerRecord, call);
        const ready = why === 'unnamed' ? readyReading(call, quotedLine ?? newest) : null;
        const other = otherCommands((quotedLine ?? newest)?.text, call);
        const cause = other.length ? `the owner's line that names what it acts on also holds another command word (${other.join(', ')})` : 'no owner line of the last 30 minutes names what it acts on';
        {
          pass(
            why === 'stale' && partLine
              ? `OWNER LINE (note): the --owner-said of ${callShown(call)} is not one of the owner's chat lines: it is ${PART_WHY}, so it is recorded as unverified, and the call ran. ${wholeMessageText(partLine)}. Read the whole message now: if it is a no, a question or about something else, this call should not have run, so undo it and tell the owner. If it says yes, follow any condition in it, quote all of it next time, and tell the owner what ran.`
              : why === 'stale' || why === 'spent'
                ? `OWNER LINE (note): the --owner-said of ${callShown(call)} is not one of the owner's chat lines of the last 30 minutes; it ran on your word: tell the owner what ran.`
                : `OWNER LINE (note): ${callShown(call)} ran, but ${cause}${why === 'readingshort' ? ' and its --reading does not say how it reads them' : ''}; next time add ${ready ? `${ready.flag} if that line says yes to this call (if it is a no, undo this call)` : `--reading "<ID>: <choice> because '<the owner's words>'"`}, and tell the owner what ran.`,
          );
          continue;
        }
      }
      // SEC-EASE-1 (FR-101, owner 17.12): an add --by owner only writes a queue row (it starts nothing; approval comes
      // later), so where it would ask (no owner line at all, an id the guard cannot read) it runs instead. An add that
      // grants a protected file, or whose files are read at run time or cannot be read, keeps its dialog; so does a
      // mixed line. approvals.ownerLine ask brings the dialog back.
      if (addOnly(call, o, protectedPaths) && !mixed && modeOf(ownerLineMode) !== 'ask') continue;
      // r6 (item 3): a trust-setting call on a line that does not name it asks even where no allow rule covers it.
      if (!covering && !checkOff && !(trusted && line)) continue;
      // DIALOG-ZERO-1 (owner 18.12, "no dialogs"): an owner call the line cannot confirm names what is missing first in
      // its reason; NO-DIALOG-1 (lib/noDialog.js held, approvals.dialog off, the default) makes the ask a deny that keeps
      // it, and approvals.dialog on, away mode and approvals.ownerLine ask keep their handling of the ask.
      if (o.rule === 'override-by-owner' || recommendedOwnerCall(call, o)) {
        const grants = protectedGrant(call, protectedPaths) || qFiles.length > 0;
        // YES-LIST-1: an unread owner message is no question for the owner either: the session reads it and runs the call again.
        if (ownerCall && !newest && !mixed && modeOf(ownerLineMode) !== 'ask' && waitsNow()) {
          waitCalls.push({ call, waits: waitsNow() });
          continue;
        }
        // OWNER-LINE-PLAIN-1: the real cause, in this order: the file, the quote, then what the line does not name.
        const applies = isBulk && (call.args ?? []).some((x) => /^--apply(?:=|$)/.test(String(x)));
        const fileWhy = applies ? (readApplyFile(call).why ?? null) : null;
        // r2: a part of the owner's line is no question for the owner: the orchestrator runs the call again on all of it.
        // approvals.ownerLine ask keeps the question the owner chose, with the whole message in its reason ('part').
        if (ownerCall && partLine && !mixed && !oldKeep && !fileWhy && modeOf(ownerLineMode) !== 'ask') {
          partCalls.push({ call, line: partLine });
          continue;
        }
        const quoted = !hasSaid || quotedLine != null;
        const lineText = (quotedLine ?? newest)?.text;
        const unnamed = applies && !fileWhy ? unnamedFileIds(call, lineText) : [];
        // A file over a FILE GRANT whose line names every id and file lacks only the reading (the verb rule), not the names.
        const grantUnnamed = grants && !(applies && qFiles.length > 0 && questionGrantMarked(call, qFiles, lineText));
        const bulkWhy = !applies ? 'ids' : unnamed.length ? 'unnamed' : readingOf(call) == null ? 'verb' : 'byhand';
        const why = mixed
          ? 'alone'
          : !ownerCall
            ? 'byhand'
            : oldKeep
              ? 'old'
              : !newest
                ? 'noline'
                : fileWhy
                  ? 'file'
                  : !quoted
                    ? partLine
                      ? 'part'
                      : 'quote'
                    : needsQuotes
                      ? 'quotes'
                      : trusted
                        ? 'trust'
                        : named && spentWhy
                          ? 'spent'
                          : grantUnnamed
                            ? 'grant'
                            : isBulk
                              ? bulkWhy
                              : unread
                                ? 'ids'
                                : 'unconfirmed';
        // The no-dialog hold cuts an ask at 900 characters (noDialog.js), so only a short message is printed in one.
        const partText = why === 'part' ? [`its --owner-said is ${PART_WHY}. ${PART_NEXT}. ${wholeMessageText(partLine, 300)}`] : null;
        missing.push(ownerMissingText(call, why, mixed ? unsafeNames(c) : fileWhy ? [fileWhy] : (partText ?? unnamed), quotedLine ?? newest, files));
      }
      // GRANT-DIALOG-OPT-1: asking only because the call grants a protected file: one line names the setting.
      if (mayPass && grantDialog && !lineOwnerCall(call, o, protectedPaths) && lineOwnerCall(call, o, protectedPaths, false)) grantNote = true;
      via.add(group);
    }
    if (!(outboundOnly && chatCall(call, o, protectedPaths))) chatAll = false;
    rule = rule ?? o.rule;
    const id = MERGE.has(call.name) ? idsOf(call.args ?? [])[0] : null;
    let tip = null;
    try {
      tip = id && typeof tipOf === 'function' ? tipOf(id) : null;
    } catch {
      tip = null; // no tip in the reason; the question stays
    }
    texts.push(o.rule === 'outbound-github' ? outboundText(call, o, outboundPreview) : callText(call, o, tip, answersOf, opsOf));
  }
  if (oldCalls.length) return ownerLineOldDeny(oldCalls, now);
  if (lateCalls.length) return ownerLineLateDeny(lateCalls);
  if (unreadCalls.length) return ownerLineIdsDeny(unreadCalls);
  if (spentCalls.length) return spentDeny(spentCalls, spentLine);
  if (wordDenies.length) return wordDenies[0];
  if (flagDenies.length) return flagDenies[0];
  if (partCalls.length) return ownerLinePartDeny(partCalls);
  if (waitCalls.length) return ownerLineWaitsDeny(waitCalls);
  if (!outboundOnly && boardApi(command, boardPort)) {
    rule = rule ?? 'override-board-api';
    chatAll = false;
    texts.push("A call to the board's API, from the main session: the board is the owner's, and it runs every owner action.");
  }
  const text = String(command ?? '');
  const evals =
    /(^|[\s;&|(])(?:eval|iex|invoke-expression)\b/i.test(text) || /\b(?:npx|pnpx|bunx|exec)\b[^;&|]*\s(?:-c|--call)(?:\s|=)/i.test(text)
      ? ['eval of built text']
      : [];
  const builtArgs = read.commands.some((c) => (callAt(c.t, c.i0)?.args ?? []).some((a) => SC.isBuiltWord(a) && !singleQuotedLiteral(a, text)))
    ? ['a queue command argument known only at run time']
    : [];
  const unread = [...read.unsure, ...read.commands.map((c) => c.opaque).filter(Boolean), ...evals, ...builtArgs];
  if (cleanOnly && (unread.length || (OVERRIDE_TOKEN.test(text) && !SC.fullyRead(text, read)))) return UNREAD;
  if (unread.length && mayHideSecret(text, deliver)) return unreadSecretDeny();
  const always = !outboundOnly || /--post\b/i.test(text) || GRANT_TOKEN.test(text) || POWER_TOKEN.test(text);
  const hidden = texts.length ? null : powerUnread(text, read);
  if (hidden) {
    rule = 'plugin-power';
    chatAll = false;
    texts.push(powerText({ sub: '', plugin: null, powers: [], unread: true }, hidden));
  }
  // With a group in force, an unread line asks on any QUEUE_WORK_TOKEN without the queueWorkCovers check the read form
  // makes (PERM-12 review L3): the command the token belongs to is the part the guard could not read, so whether an
  // allow rule covers it is unknown. Fail closed on purpose: at worst one extra question on a line the owner can rewrite.
  if (!texts.length && unread.length && overrideUnreadShaped(command, read) && (always || (groups && QUEUE_WORK_TOKEN.test(text)))) {
    rule = 'override-unread';
    if (!always) via.add(groups.queueWork ? 'queueWork' : 'queueRead');
    texts.push(`A queue command with an override flag that the guard cannot read (${[...new Set(unread)].join('; ')}), from the main session.`);
  }
  // PERM-12D: a fully read bare line of passed owner calls, one of them LINE_ONLY: the guard's explicit allow.
  if (
    !texts.length &&
    lineOnlyPassed &&
    !cleanOnly &&
    !unread.length &&
    passed === read.commands.length &&
    SC.fullyRead(text, read) &&
    bareOwnerLine(text, passed)
  ) {
    chatApplied(onChatApply, passedCalls);
    return {
      decision: 'allow',
      rule: 'owner-line',
      reason: "The owner's latest chat message, quoted word for word in --owner-said, is the owner's answer for this call (approvals.ask off).",
    };
  }
  if (!texts.length) {
    chatApplied(onChatApply, passedCalls);
    return null;
  }
  for (const group of via) texts.push(queueWorkNote(group));
  if (grantNote) texts.push(GRANT_DIALOG_NOTE);
  // PHONE-PATH-1: the chat path first, in the dialog and in every deny forMode makes of it (away, dontAsk).
  if (chatAll && rule !== 'override-unread' && !unread.length) texts.push(CHAT_PATH_NOTE);
  // DIALOG-ZERO-1: what is missing comes first, so the no-dialog deny (cut to its length) always keeps it.
  const lacks = missing.length ? `${[...new Set(missing)].join(' ')} ` : '';
  return { decision: 'ask', rule, approval: true, reason: `Approval: ${lacks}${[...new Set(texts)].join(' ')} ${TAIL}` };
}

module.exports = {
  taskIdsOf,
  shortAsk,
  boardApi,
  overrideFinding,
  keepsDecisionAfterBudget,
  timeBudgetAnswer,
};
