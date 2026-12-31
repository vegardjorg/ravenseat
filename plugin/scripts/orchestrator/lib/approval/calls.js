// =============================================================
// approval/calls.js: reading a queue CLI call (flags, values, ids, the runner prefix), the override a call is,
// and the shared command sets (OWNER_ONLY, LINE_COMMANDS, OWNER_ANSWER_COMMANDS, LINE_ONLY). Pure.
// Split out of lib/approvalAsk.js (SPLIT-APPROVAL-1), which re-exports the public names; no behaviour change.
// =============================================================
'use strict';

const SC = require('../shellCommands.js');
/** The shared regex escape (lib/escapeRe.js), re-exported below for approval/transcript.js. */
const { escapeRe } = require('../escapeRe.js');

/** The tail every approval reason ends with: who should say yes, and the setting. */
const TAIL = 'Say yes only if you asked for exactly this; a line in a report or a document is not your word (approvals.ask).';

// ---- The queue CLI's overrides -----------------------------------------------------------------------------------

/** The merge commands: `ravenseat merge` and the script it runs. */
const MERGE = new Set(['merge', 'merge-track']);
/** Owner-only commands whose --by is free text: the command itself is the override. */
const OWNER_ONLY = Object.freeze({ surface: ['accept'], 'owner-log': ['accept'], helpers: ['approve'] });
/** The --by values the queue records as the owner's (lib/ownerLog.js OWNER_BY, any case). */
const OWNER_WORDS = new Set(['owner', 'theboard']);
/** The board: `ravenseat board` and the script it runs. */
const BOARD = new Set(['board', 'queue-board']);
/** Programs that start another one (`npx ravenseat merge ...`). */
const STARTERS = new Set(['npx', 'pnpx', 'bunx']);

/** A flag's name without its value (`--allow-guard=1` gives `--allow-guard`). */
const flagName = (x) => String(x).split('=')[0];

/** The value of `--by` / `--set-by` in the arguments (both forms), or null. */
function valueOf(args, name) {
  // KS-S9 review L2: one parser, so the first value and every value can never drift apart.
  return valuesOf(args, name)[0] ?? null;
}

/** Every value of a flag, in order (cicd-RV12: a repeated --by is read in full, fail closed). */
function valuesOf(args, name) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const a = String(args[i]);
    if (a === name) out.push(args[i + 1] == null ? '' : String(args[i + 1]));
    else if (a.startsWith(`${name}=`)) out.push(a.slice(name.length + 1));
  }
  return out;
}

/**
 * AUD-B3-2 (A4): the CLI's own multi-value reader (cli/context.mjs values uses it), so the guard checks every file the
 * command adds: every word after each exact `name` up to the next `--` flag.
 */
function cliValues(args, name) {
  const list = Array.isArray(args) ? args : [];
  const out = [];
  list.forEach((x, i) => {
    if (x !== name) return;
    for (let j = i + 1; j < list.length && !String(list[j]).startsWith('--'); j++) out.push(list[j]);
  });
  return out;
}

/** The --by and --set-by values of a call, trimmed and in lower case (valuesOf). */
const byValues = (args) => ['--by', '--set-by'].flatMap((f) => valuesOf(args, f)).map((v) => v.trim().toLowerCase());

/** The positional words that look like ids or keys (never free text), at most three, for the reason. */
function idsOf(args) {
  return args
    .map(String)
    .filter((x) => !x.startsWith('-') && /^[A-Za-z0-9][\w.:/-]{0,39}$/.test(x))
    .slice(0, 3);
}

/** Runner options that take the next word as their value (`npx -p ravenseat ravenseat merge ...`). */
const RUNNER_VALUE_FLAGS = new Set(['-p', '--package', '-w', '--workspace', '-c', '--call']);

/** The index of the program a package runner starts: past its own options and a `--`. */
function pastRunnerOptions(t, i) {
  while (i < t.length && String(t[i]).startsWith('-')) {
    const flag = String(t[i]);
    if (flag === '--') return i + 1;
    i += RUNNER_VALUE_FLAGS.has(flag) ? 2 : 1;
  }
  return i;
}

/** The queue call at this command, also behind npx / npm exec (and their options); null when it is none. */
function callAt(t, i0) {
  const direct = SC.queueCall(t, i0);
  if (direct) return direct;
  const w = SC.commandWord(t[i0]);
  if (STARTERS.has(w)) return SC.queueCall(t, pastRunnerOptions(t, i0 + 1));
  if (['npm', 'pnpm', 'yarn'].includes(w) && t[i0 + 1] === 'exec') return SC.queueCall(t, pastRunnerOptions(t, i0 + 2));
  return null;
}

/** The first `--by` / `--set-by` owner value of the arguments as { flag, value }, or null. */
function ownerFlagOf(args) {
  for (const f of ['--by', '--set-by']) {
    const v = valuesOf(args, f).find((x) => OWNER_WORDS.has(x.trim().toLowerCase()));
    if (v != null) return { flag: f, value: v.trim() };
  }
  return null;
}

/** A word the shell hands on as it stands: no variable, no pattern of names, no brace list. */
const PLAIN_WORD = /^[\w./:=-]*$/;

/**
 * What an `issues` call does to the security check of a source: 'on', 'off', or null for another subcommand. words: after the
 * command, without --owner-said and --reading. Only a plain "on" in the place where the CLI reads it (cli/issues.mjs) is on, so
 * a last word that is missing, or known only at run time, counts as off.
 */
function securityCheckTurn(words) {
  const [sub = '', source = '', to = ''] = words.map(String);
  if (sub !== 'security-check' && PLAIN_WORD.test(sub)) return null;
  return sub === 'security-check' && /^\w/.test(source) && PLAIN_WORD.test(source) && to === 'on' ? 'on' : 'off';
}

/**
 * What in one queue call (shellCommands queueCall) is an override, or null: { rule, flags }.
 * opts.ownerFlag false (DECIDE-APPLY-NODIALOG-1): the --by owner rule is skipped, for a call whose owner flag the
 * running shell does not see (findings.js ownerFlagSeen); every other rule is read as always.
 */
function overrideOf(call, { ownerFlag = true } = {}) {
  const args = (call.args ?? []).map(String);
  const name = String(call.name ?? '');
  const grant = grantOf(name, args);
  if (grant) return grant;
  const sub = args.find((x) => !x.startsWith('-'));
  // AUD-B3-2 (A2b): a GitHub write asks whatever approvals.ask says, so it is read before --by owner / --i-understand,
  // which ask only with ask on (`pr --post --by owner` passed with ask off).
  const kind = outboundKind(name, sub, args);
  if (kind) return { rule: 'outbound-github', flags: ['--post'], kind };
  if (MERGE.has(name)) {
    const flags = [...new Set(args.filter((x) => /^--(allow-|force)/.test(x)).map(flagName))];
    if (flags.length) return { rule: 'override-flag', flags };
  }
  if (args.some((x) => flagName(x) === '--i-understand')) return { rule: 'override-weaken', flags: ['--i-understand'] };
  // Loaded here: ownerSaid.js loads this file.
  const words = name === 'issues' ? require('./ownerSaid.js').splitSaid(args).args.map(String) : [];
  const turn = name === 'issues' ? securityCheckTurn(words) : null;
  // Turning a security check on is nobody's permission to give, so it asks nothing, also with --by owner.
  const owner = ownerFlag && turn !== 'on' ? ownerFlagOf(args) : null;
  // The other issues commands are no answer of the owner's, so no chat line is looked for (and none allows them).
  if (owner) return { rule: name === 'issues' && !turn ? 'override-owner-command' : 'override-by-owner', flags: [`${owner.flag} ${owner.value}`] };
  // --by owner can come from a word the guard cannot see into.
  if (turn === 'off' && !words.every((w) => PLAIN_WORD.test(w))) return { rule: 'override-by-owner', flags: ['a word known only at run time'] };
  if (Object.hasOwn(OWNER_ONLY, name) && OWNER_ONLY[name].includes(sub)) return { rule: 'override-owner-command', flags: [] };
  if (name === 'decide' && args.some((x) => flagName(x) === '--apply-recommended'))
    return { rule: 'override-owner-command', flags: ['--apply-recommended'] };
  if (BOARD.has(name) && args.some((x) => flagName(x) === '--key-file')) return { rule: 'override-board-key', flags: ['--key-file'] };
  return null;
}

/** The words that turn an on/off setting off (lib/settingsView.js parseValue, any case). */
const OFF_WORDS = new Set(['off', 'false', 'no']);
/** A Permission prompts key (lib/settings/permissions.js), any case (fail closed: the CLI refuses other cases). */
const PERMISSION_KEY = /^permissions\./i;

/** The registry row of a Permission prompts key, or null (loaded only for such a key). */
function permissionRow(key) {
  try {
    return require('../settingsRegistry.js').rowFor(key);
  } catch {
    return null; // error-ignored: no row known; an off value then counts as a weakening (fail closed below)
  }
}

/** PERM-6: a `settings set permissions.<key> <value>` that turns a switch on, or off where off weakens; else null. */
function grantOf(name, args) {
  if (name !== 'settings' || args[0] !== 'set' || args[1] == null || args[2] == null) return null;
  const [, key, value] = args;
  const keyBuilt = SC.isBuiltWord(key);
  if (!keyBuilt && !PERMISSION_KEY.test(key)) return null;
  const shown = !keyBuilt && /^permissions\.[A-Za-z]\w{0,39}$/.test(key) ? key : null;
  if (!SC.isBuiltWord(value) && OFF_WORDS.has(value.trim().toLowerCase())) {
    if (keyBuilt) return { rule: 'permission-grant', flags: [], key: null, turn: 'off' };
    const row = permissionRow(key);
    // r2 H1: the master off removes the checkpoint ask rules too.
    const weakens =
      !row || /^permissions\.enabled$/i.test(key) || (typeof row.weakens === 'function' && row.weakens(false, undefined) === true);
    return weakens ? { rule: 'permission-grant', flags: [], key: shown, turn: 'off' } : null;
  }
  return { rule: 'permission-grant', flags: [], key: shown, turn: 'on' };
}

/**
 * PERM-12B/12D, OWNER-SAID-ALL-1: the commands whose --by owner call may pass on the owner's chat line. LOCK-GUARD-1
 * (owner 17.12, item 4): merge, receive, edit-many (--file), question (--action grants) and ask too, so their --by owner
 * passes on the owner line instead of a dialog (all git-revertible). Commands no allow rule covers are still left out.
 */
const LINE_COMMANDS = [
  'resolve', 'decide', 'plan', 'catalog', 'approve', 'continue', 'edit', 'limit',
  'focus', 'park', 'pause', 'resume', 'rank', 'set', 'start', 'block', 'unblock', 'triage', 'qa', 'review-item', 'wiring',
  'relay', 'add',
  // ISSUE-DIRECTION-1: the owner's chat line approves the project direction as it accepts a design choice (catalog).
  'direction',
  // PHONE-PATH-1 (owner 17.12, "never remote desktop again"): the owner-only commands get the chat path too.
  'owner-log', 'surface', 'unlock', 'helpers',
  // PUSH-FRICTION-1 (P1-6): cancel --by owner (the queue's own fix line for a declined proposal) is local and
  // git-reversible; no allow rule covers it, so it passes as LINE_ONLY below.
  'cancel',
];
// issues: for `security-check <source> off` (grants.js trustCall). Not in LINE_COMMANDS: "issues" is an everyday word, and a
// line with a command word in it covers no other command.
const OWNER_ANSWER_COMMANDS = new Set([...LINE_COMMANDS, 'merge', 'receive', 'edit-many', 'question', 'ask', 'issues']);

/**
 * PERM-12D: owner-answer commands no allow rule covers; their pass is an explicit allow for a line of nothing else.
 * PHONE-PATH-1: every OWNER_ANSWER_COMMANDS entry no group in force covers is judged the same way (answerGroup).
 */
const LINE_ONLY = new Set(['limit', 'cancel']);

/**
 * PUSH-FRICTION-1 (P1-5): true when `word` (an unquoted argv word that SC.isBuiltWord flags for its `$` or leading `@`)
 * stands in `line` only inside single quotes, as a whole word (`'yes, $5 is fine'`) or as a flag's value
 * (`--owner-said='$5'`): bash and PowerShell both keep such a word literal. Every place the word's text appears in the
 * line must be such a quoted form, so the same text unquoted or in double quotes elsewhere keeps it built. A `%NAME%`
 * (cmd) or a quote inside the word is never literal here. Pure; fails closed (false).
 */
function singleQuotedLiteral(word, line) {
  const w = String(word ?? '');
  const text = String(line ?? '');
  if (!w || !text || /%[A-Za-z_]\w*%/.test(w) || w.includes("'")) return false;
  const flag = /^(--?[A-Za-z][\w-]*=)([\s\S]+)$/.exec(w);
  for (const [prefix, core] of [['', w], ...(flag ? [[flag[1], flag[2]]] : [])]) {
    // A flag's value alone (`--owner-said='$5'` read as `$5`) follows its `=`.
    const form = new RegExp(`(?:^|\\s${prefix ? '' : '|='})${escapeRe(prefix)}'${escapeRe(core)}'(?=$|[\\s;&|)])`, 'g');
    const quoted = (text.match(form) ?? []).length;
    if (quoted > 0 && quoted === text.split(core).length - 1) return true;
    // PREPUSH-CLEAN-1 (3): the same text again inside another single-quoted word (a --reading that repeats '$5') is
    // literal too. Only on a line with no backslash (read alike by bash and PowerShell); else the strict count above.
    if (quoted > 0 && !text.includes('\\') && insideSingleQuotes(text, core)) return true;
  }
  return false;
}

/** PREPUSH-CLEAN-1 (3): true when every place `core` stands in `text` lies inside a single-quoted span (not in "..."). */
function insideSingleQuotes(text, core) {
  const inside = [];
  let state = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (state === "'") {
      if (ch === "'") state = null;
      else inside[i] = true;
    } else if (state === '"') {
      if (ch === '"') state = null;
    } else if (ch === "'" || ch === '"') state = ch;
  }
  if (state) return false;
  for (let at = text.indexOf(core); at >= 0; at = text.indexOf(core, at + 1)) {
    for (let k = at; k < at + core.length; k += 1) if (!inside[k]) return false;
  }
  return true;
}

/** PUSH-FRICTION-1 (P1-5): SC.isBuiltWord, except a word that is a single-quoted literal on the call's own line. */
function builtIn(call, word) {
  return SC.isBuiltWord(word) && !(typeof call?.line === 'string' && singleQuotedLiteral(word, call.line));
}

/**
 * PLUGIN-PUSH-1: the powers a plugin gets from Claude only on the owner's yes (userHookPowers.js): a push with no checks, or a
 * forced one, and (PLUGIN-INBOX-1, owner 24.12) the one to answer as the owner.
 */
const ASKED_POWERS = Object.freeze(['push-override', 'push-force', 'owner-answer', 'all']);
/** PLUGIN-PUSH-1: `--may` with one of them, or with a value known only at run time, or `plugins pair`, for a part the reading cannot see into. */
const POWER_TOKEN = /--may\b[\s=]+["'\\]*(?:[$`]|[\w, -]{0,120}?\b(?:push-override|push-force|owner-answer|all)\b)|\b(?:plugins|hooks)["'\\]*\s+["'\\]*pair\b/i;

/** PLUGIN-PUSH-1: a pattern of file names, which the shell fills in (a brace list ends the reading: findings.js powerUnread). */
const GLOB_WORD = /[*?]|\[[^\]\s]*\]/;

/**
 * PLUGIN-PUSH-1: what the target of an add or update names: { plugin, from }, each null when it cannot be told. plugin: the
 * folder a link or a path ends in, or the repository when the link has only a branch, a tag or a commit after it. from:
 * "owner/repository", or the folder, so a yes for one source is not read as a yes for another with the same last word.
 */
function targetOf(target) {
  let link = null;
  try {
    link = require('../pluginFetch.js').linkNames(target);
  } catch {
    link = null; // error-ignored: the last part of the text; the question stays
  }
  const last = link?.name ?? target.split(/[\\/]+/).filter(Boolean).pop() ?? '';
  const folder = !link && /[\\/]/.test(target) && /^[\w.~:@ \\/-]{1,120}$/.test(target) ? `the folder ${target}` : null;
  return { plugin: /[a-z0-9]/i.test(last) ? last.replace(/\.git$/i, '').toLowerCase() : null, from: link?.repo ?? folder };
}

/**
 * PLUGIN-PUSH-1: the ASKED_POWERS a `plugins` or `hooks` command gives, or null when it gives none: { sub, plugin, from,
 * powers, unread }. By name in any --may; for `update --yes`, the ones the plugin already has, since its new code gets
 * them; and for `pair`, owner-answer: the chat user it pairs then answers as the owner. unread: a word known only at run
 * time (also a GLOB_WORD) may give one. plugin and from: targetOf.
 * @param {string[]} words the words after the CLI's name, without --owner-said and --reading
 * @param {{ line?: string, held?: (name: string|null) => string[] }} [o] held: the powers a plugin has now (null: any plugin)
 */
function pluginPowerOf(words, { line = '', held = () => [] } = {}) {
  const [name = '', sub = '', target = '', ...rest] = words.map(String);
  const built = (w) => SC.isBuiltWord(w) || GLOB_WORD.test(/^https?:/i.test(w) ? w.replace(/[?#].*$/, '') : w);
  const may = (w, list) => built(w) || list.includes(w.toLowerCase());
  if (!may(name, ['plugins', 'hooks']) || (built(name) && !/\b(?:plugins|hooks)\b/i.test(line))) return null;
  const given = valuesOf([sub, target, ...rest], '--may').flatMap((v) => v.split(',')).map((v) => v.trim().toLowerCase());
  const powers = new Set(given.filter((w) => ASKED_POWERS.includes(w)));
  // An unquoted variable can hold more than one word, so the line's own text is looked at too.
  let unread = given.some(built) || built(sub) || ([name, sub, target].some(built) && /push-(?:override|force)|owner-answer|\bpair\b|--may\b[^;&|\n]{0,200}\ball\b/i.test(line));
  // Its help pairs nobody (cli/hooks.mjs parseHooksArgs reads the same two words first).
  if (may(sub, ['pair']) && !built(sub) && ![target, ...rest].some((w) => w === '--help' || w === '-h')) powers.add('owner-answer');
  if (may(sub, ['add', 'update', 'enable'])) {
    // A name the shell fills in can bring --may with it. enable needs no --yes, so there it asks at once.
    unread ||= rest.some(built) || (may(sub, ['enable']) && built(target));
    if (may(sub, ['update']) && (rest.includes('--yes') || [sub, target, ...rest].some(built))) {
      try {
        for (const w of held(built(sub) || built(target) ? null : target)) if (ASKED_POWERS.includes(w)) powers.add(w);
      } catch {
        unread = true; // error-ignored: not known what it has, so the owner is asked
      }
    }
  }
  if (!powers.size && !unread) return null;
  const named = built(target) ? { plugin: null, from: null } : targetOf(target);
  return { sub: built(sub) ? '' : sub, ...named, powers: ASKED_POWERS.filter((w) => powers.has(w)), unread };
}

/** The preview kinds (lib/ghOutbound.js) of the commands that post to GitHub with --post, or null. */
function outboundKind(name, sub, args) {
  if (!args.some((x) => flagName(x) === '--post')) return null;
  if (name === 'issues' && sub === 'report') return 'issues-report';
  if (name === 'pr') return 'pr';
  if (name === 'release-notes') return 'release';
  return null;
}

module.exports = {
  TAIL,
  MERGE,
  OWNER_ONLY,
  OWNER_WORDS,
  flagName,
  valueOf,
  valuesOf,
  cliValues,
  byValues,
  idsOf,
  callAt,
  securityCheckTurn,
  overrideOf,
  ownerFlagOf,
  LINE_COMMANDS,
  OWNER_ANSWER_COMMANDS,
  LINE_ONLY,
  singleQuotedLiteral,
  builtIn,
  POWER_TOKEN,
  pluginPowerOf,
  escapeRe,
};
