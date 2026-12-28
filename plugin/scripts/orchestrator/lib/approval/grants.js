// =============================================================
// approval/grants.js: protected grants: the permission rows a call grants, the queue work groups that cover it,
// the critical calls, edit --add-files on protected paths, the grant dialog note and the line that names a grant.
// Split out of lib/approvalAsk.js (SPLIT-APPROVAL-1), which re-exports the public names; no behaviour change.
// =============================================================
'use strict';

const NAMES = require('../productNames.js');
const SC = require('../shellCommands.js');
const { OWNER_ONLY, flagName, valuesOf, cliValues, byValues, OWNER_ANSWER_COMMANDS, LINE_ONLY } = require('./calls.js');
const { splitSaid, readingOf } = require('./ownerSaid.js');
const { callIds, lineTokens, namesId } = require('./ownerLine.js');

/** The dialog text for a permission grant: what the switch does to .claude/settings.local.json. */
function grantText(o) {
  const key = o.key ?? '(a key the guard does not show: built at run time or not a plain key)';
  if (o.turn === 'off' && o.key === 'permissions.enabled')
    return (
      'turns off the Permission prompts master switch permissions.enabled, from the main session. It removes every rule ' +
      'Ravenseat wrote to .claude/settings.local.json at once, the ask rules for the must-confirm steps included. ' +
      'Turning off an allowance never asks.'
    );
  if (o.turn === 'off')
    return (
      `turns off the Permission prompts switch ${key}, from the main session. A switch whose off weakens a guard ` +
      '(checkpoints) removes its ask rules from .claude/settings.local.json at once, so the must-confirm steps no ' +
      'longer ask you. Turning off an allowance never asks.'
    );
  const what =
    o.key === 'permissions.checkpoints'
      ? 'It writes the ask rules for the must-confirm steps to .claude/settings.local.json at once.'
      : 'It writes rules to .claude/settings.local.json at once, so later steps can run without asking you.';
  return `turns on the Permission prompts switch ${key}, from the main session. ${what} Turning off an allowance never asks.`;
}

/** A line the reading cannot see into that may turn a Permission prompts switch on (the unread rule, PERM-6). */
const GRANT_TOKEN = /\bsettings\s+set\s+\S*permissions\./i;

/** The rules that ask whatever approvals.ask says (ASK-OFF keeps them): a GitHub write and a permission grant. */
const ALWAYS_RULES = new Set(['outbound-github', 'permission-grant']);

/** PERM-12: the rules that also ask with approvals.ask off while queueWork is on, on a call its allow rules cover. */
const QUEUE_WORK_RULES = new Set(['override-flag', 'override-by-owner', 'override-weaken']);
/** PERM-12: the tokens of those rules (and decide's --apply-recommended), for a line the reading cannot see into. */
const QUEUE_WORK_TOKEN = /--allow-|--force|--i-understand|--apply-recommended|--(?:set-)?by[\s=]+["']?(?:owner|theboard)\b/i;

/** PERM-12: the reason's added line when only a group's allow rules make it ask, so the owner sees why with ask off. */
const queueWorkNote = (group) =>
  `It asks with approvals.ask off because permissions.${group} lets this command run without Claude Code's own prompt.`;

/** PERM-12: the group in force whose allow rules (permissionRules.js GROUPS) cover this queue command, or null. */
function coveringGroup(name, groups) {
  if (!groups) return null;
  const G = require('../permissionRules.js').GROUPS;
  const n = String(name ?? '');
  if (groups.queueWork && G.queueWork.includes(n)) return 'queueWork';
  if (groups.queueRead && G.queueRead.includes(n)) return 'queueRead';
  return null;
}

/** PHONE-PATH-1: true when a queue command is in the allow list of queueWork or queueRead (permissionRules GROUPS). */
function inAnyGroup(name) {
  const G = require('../permissionRules.js').GROUPS;
  return G.queueWork.includes(name) || G.queueRead.includes(name);
}

/**
 * PERM-12D: the group an owner-answer call is judged under (a LINE_ONLY command: any group in force), or null.
 * PHONE-PATH-1: an owner-answer command no group's allow rules list at all (surface, owner-log, unlock, helpers) is
 * judged like LINE_ONLY, so its owner line pass is an explicit allow and no Claude Code prompt waits. A command of a
 * group that is off keeps its old reading (the owner turned that group off).
 */
function answerGroup(name, groups) {
  const g = coveringGroup(name, groups);
  const n = String(name ?? '');
  if (g || !groups || !(LINE_ONLY.has(n) || (OWNER_ANSWER_COMMANDS.has(n) && !inAnyGroup(n)))) return g;
  return groups.queueWork ? 'queueWork' : 'queueRead';
}

/** PERM-12B: decide's own owner command (--apply-recommended records owner answers in bulk), kept like --by owner. */
const keptRule = (o, call) => QUEUE_WORK_RULES.has(o.rule) || (o.rule === 'override-owner-command' && call.name === 'decide');

/**
 * LOCK-GUARD-1 r7 (owner 17.12 "Yes": the flipped list, replaces the r6 grant-capable denylist): the queue calls known
 * to be safe beside an owner answer call on the same line. Any other queue call keeps the dialog (fail closed).
 */
// DIALOG-ZERO-1 (owner 18.12): review-item is a local queue write like resolve and approve (it registers no question).
const SAME_LINE_SAFE = new Set(['resolve', 'approve', 'decide', 'review-item', 'fill', 'next', 'show', 'pulse-check', 'info', 'receive', 'help', 'blockers', 'status', 'list']);
const SAME_LINE_SAFE_SUBS = { plan: ['show', 'get'], catalog: ['show', 'check', 'find'] };

/**
 * LOCK-GUARD-1 r6 (item 3): the calls that change trust settings (surface accept, owner-log accept, helpers approve,
 * unlock --force). They never take the note branch: an unrelated or unmatched owner line keeps the one dialog; only the
 * owner's own line (it names the call, or a bare assent to the question) passes them, never a --reading (r7, H2).
 */
function trustCall(call) {
  const name = String(call?.name ?? '');
  const args = (call?.args ?? []).map(String);
  const sub = args.find((x) => !x.startsWith('-'));
  if (name === 'unlock') return args.some((x) => flagName(x) === '--force');
  return Object.hasOwn(OWNER_ONLY, name) && OWNER_ONLY[name].includes(sub);
}

/**
 * LOCK-GUARD-1 r7: does this queue call (its words after the CLI name) make an owner answer call beside it keep the
 * dialog? Read the way the CLI reads it (cli/context.mjs: ownerSaidSplit strips --owner-said and --reading first,
 * LOCK-GUARD-2). True unless it is on SAME_LINE_SAFE and has no --file input; an empty or flag-first command word that
 * cannot be read is unsafe (fail closed).
 */
function unsafeNeighbour(words) {
  const argv = splitSaid((words ?? []).map(String)).args.map(String);
  const name = String(argv[0] ?? '').toLowerCase();
  if (!name || name.startsWith('-')) return true;
  const rest = argv.slice(1);
  if (rest.some((x) => flagName(x) === '--file')) return true;
  if (SAME_LINE_SAFE.has(name)) return false;
  const sub = rest.find((x) => !x.startsWith('-'));
  return !(Object.hasOwn(SAME_LINE_SAFE_SUBS, name) && SAME_LINE_SAFE_SUBS[name].includes(sub));
}

/**
 * PERM-12D: the names of the critical items an owner chat line never passes (they keep their dialog); exported for the
 * tests. A list of names only, read by no decision code (KS-S23): each item is held by its own check (the push guard,
 * bulkDecideBlocked, grantsProtected, CRITICAL_SHAPED ...), so adding a name here changes nothing by itself.
 * GRANT-DIALOG-OPT-1: the owner may turn off the one for protected-file-grant (approvals.protectedGrantDialog off).
 */
const CRITICAL = Object.freeze([
  'push', 'push-verdict', 'push-questions', 'push-branch', 'deploy', 'migration', 'prod', 'gh-write', 'outbound-github',
  'permission-grant', 'override-weaken', 'override-flag', 'owner-record', 'config-error', 'protected-file-grant',
  'away-line',
]);
// PHONE-PATH-1: 'decide-apply-file' left the list: a decide --apply bound by --digest whose every answered id the line
// or the reading names passes on the owner line (applyFileIds); an unbound or unreadable file keeps its dialog.

/** PERM-12B r1 (review point 4): an away mode line queued as owner question ask-<n> (lib/awayMode.js ID_RE), anywhere in a word. */
const ASK_ID = /(?:^|[^\w-])ask-\d+(?![\w-])/i;

/** decide's bulk call from a file (answers a model wrote): never a pass. */
const BULK_DECIDE = new Set(['--apply']);

/** PERM-12D: true when a decide call is a bulk call the owner line never passes (--apply, or --apply-recommended without readable --ids). */
function bulkDecideBlocked(args) {
  if (args.some((x) => BULK_DECIDE.has(flagName(x)))) return true;
  if (!args.some((x) => flagName(x) === '--apply-recommended')) return false;
  const ids = valuesOf(args, '--ids');
  return ids.length !== 1 || !ids[0].trim() || SC.isBuiltWord(ids[0]);
}

/**
 * PUSH-FRICTION-1 (P1-2): decide --apply-recommended with one readable --ids and no --by at all is the owner's call
 * (decide never asks for --by owner), so the owner line judges it as if it said --by owner. --apply <file> and an
 * unreadable --ids stay out (bulkDecideBlocked) and keep their dialog, and so does `--ids all` (the whole printed list,
 * PERM-12B r2 point 1): only a list the owner can see by its ids passes without --by.
 */
function recommendedArgs(args) {
  return (
    args.some((x) => flagName(x) === '--apply-recommended') &&
    !bulkDecideBlocked(args) &&
    byValues(args).length === 0 &&
    !valuesOf(args, '--ids').some((v) => /\ball\b/i.test(v))
  );
}

function recommendedOwnerCall(call, o) {
  if (String(call?.name ?? '') !== 'decide' || o?.rule !== 'override-owner-command') return false;
  return recommendedArgs((call.args ?? []).map(String));
}

/** PERM-12D: the edit flags that name files (a grant), and the --json fields that hold files. */
const EDIT_FILE_FLAGS = ['--add-files', '--files'];
const EDIT_FILE_FIELDS = ['owned_files', 'shared_patch', 'hotspot_patch'];

/** PERM-12D: true when an edit call grants a protected file or names files the guard cannot read (fails closed). */
function editGrantsProtected(args, extra = [], shapeOnly = false) {
  try {
    const MG = require('../mergeGuard.js');
    const OFA = require('../ownedFilesAdd.js');
    const list = [...MG.resolveProtectedPaths(undefined).list, ...(Array.isArray(extra) ? extra : [])];
    const files = [];
    // AUD-B3-2 (A4): every word the CLI reads (cli/context.mjs values: up to the next flag), and the `=` form too.
    for (const f of EDIT_FILE_FLAGS)
      for (const v of new Set([...valuesOf(args, f), ...cliValues(args, f).map(String)])) {
        if (SC.isBuiltWord(v)) return true;
        files.push(...v.split(','), ...OFA.splitFiles(v));
      }
    for (const v of valuesOf(args, '--json')) {
      if (SC.isBuiltWord(v)) return true;
      const j = JSON.parse(v);
      if (!j || typeof j !== 'object') continue;
      for (const field of EDIT_FILE_FIELDS) {
        const x = j[field];
        if (x == null) continue;
        if (!Array.isArray(x)) return true;
        files.push(...x.map((p) => (typeof p === 'string' ? p : '\0')));
      }
    }
    return files.some((p) => {
      const raw = String(p).trim();
      if (raw === '') return false; // an empty piece (`a,,b`): the CLI drops it
      if (raw.includes('\0')) return true;
      const n = OFA.norm(raw);
      // Fail closed on: a non-canonical spelling, a folder, a folder above a protected entry, a glob.
      if (n === '' || n !== raw) return true;
      if (n.endsWith('/')) return true;
      // A Win32 alias of a protected name (KS-S23, review security#6 L1): a trailing dot or space on a segment
      // ("CLAUDE.md.") or an NTFS stream ("CLAUDE.md::$DATA") names the same file on Windows: fail closed.
      if (n.includes(':') || /[. ](\/|$)/.test(n)) return true;
      if (folderHoldsProtected(n, [...MG.CORE_PROTECTED, ...list])) return true;
      if (/[*?[\]{}]/.test(n)) return true;
      if (/(^|\/)\.\.(\/|$)/.test(n) || /^([a-z]:)?\//i.test(n)) return true;
      // GRANT-DIALOG-OPT-1: shapeOnly keeps every fail-closed check above and skips only the protected-list match.
      return !shapeOnly && (MG.isProtected(n, list) || OFA.isProtected(n, list));
    });
  } catch {
    return true; // error-ignored: unknown files, so the grant keeps its dialog
  }
}

/** OWNER-SAID-ALL-1: true when an edit or add call may grant a protected file (--file always). Fails closed. */
function grantsProtected(name, args, extra = [], shapeOnly = false) {
  // EDIT-FILE-1: edit --file is read at run time too (cli/taskEdit.mjs), so its owned_files are not seen here.
  if (name === 'edit') return args.some((x) => flagName(x) === '--file') || editGrantsProtected(args, extra, shapeOnly);
  if (name !== 'add') return false;
  try {
    if (args.some((x) => flagName(x) === '--file')) return true; // the task file is read at run time (tasks.mjs)
    const rest = [];
    for (let i = 0; i < args.length; i += 1) {
      const x = String(args[i]);
      if (x === '--json') {
        i += 1;
        continue;
      }
      if (!x.startsWith('--json=')) rest.push(x);
    }
    if (editGrantsProtected(rest, extra, shapeOnly)) return true;
    for (const v of valuesOf(args, '--json')) {
      if (SC.isBuiltWord(v)) return true;
      const j = JSON.parse(v);
      const tasks = Array.isArray(j) ? j : j && typeof j === 'object' && Array.isArray(j.tasks) ? [j, ...j.tasks] : [j];
      for (const t of tasks) {
        if (t == null || typeof t !== 'object') {
          if (shapeOnly) return true; // GRANT-DIALOG-OPT-1: a task that is no object is unread, so it keeps its dialog
          continue;
        }
        if (editGrantsProtected(['--json', JSON.stringify(t)], extra, shapeOnly)) return true;
      }
    }
    return false;
  } catch {
    return true; // error-ignored: unknown files, so the grant keeps its dialog
  }
}

/**
 * GRANT-DIALOG-OPT-1: the advanced row approvals.protectedGrantDialog. 'off' (or false) lets a protected-file grant pass
 * on the owner line like any other owner call; any other value, a missing one and a reader that throws are 'on' (the
 * dialog, fail closed).
 */
function grantDialogOn(value) {
  try {
    const v = typeof value === 'function' ? value() : value;
    return !(v === false || String(v ?? '').trim().toLowerCase() === 'off');
  } catch {
    return true; // error-ignored: the safe default (the dialog) stands
  }
}

/** GRANT-DIALOG-OPT-1: the line the dialog adds when it asks only because the call grants a protected file. */
const GRANT_DIALOG_NOTE =
  'A protected file is granted here, so your chat yes is checked once more in this dialog. A plain yes to a chat ' +
  'question that names the task id and every granted file skips it, and so does a chat line that names them. To skip this check always: ' +
  `${NAMES.CLI_NAME} settings set approvals.protectedGrantDialog off.`;

/**
 * GRANT-DIALOG-OPT-1: true when a grant's files cannot be read exactly: every fail-closed case of grantsProtected
 * (a run-time word, a --json that does not parse or has a non-list or non-string entry, a task that is no object,
 * add --file whose task file is read at run time, a folder, a glob, a non-canonical or outside path), only not the
 * match against the protected list. Such a grant keeps its dialog even with approvals.protectedGrantDialog off.
 */
function grantUnreadable(name, args, extra = []) {
  return grantsProtected(name, args, extra, true);
}

/**
 * OWNER-GRANT-LINE-1: the files an edit or add call grants (--add-files, --files, the --json file fields; add --json
 * tasks too), each as written, or null when they cannot be read. Never throws.
 */
function grantFiles(name, args) {
  try {
    const files = [];
    const fromFlags = (list) => {
      for (const f of EDIT_FILE_FLAGS)
        for (const v of new Set([...valuesOf(list, f), ...cliValues(list, f).map(String)])) files.push(...v.split(','));
    };
    const fromTask = (j) => {
      for (const field of EDIT_FILE_FIELDS) if (Array.isArray(j?.[field])) files.push(...j[field].map(String));
    };
    if (name === 'edit') {
      fromFlags(args);
      for (const v of valuesOf(args, '--json')) fromTask(JSON.parse(v));
    } else if (name === 'add') {
      fromFlags(args.filter((x, i) => x !== '--json' && args[i - 1] !== '--json' && !String(x).startsWith('--json=')));
      for (const v of valuesOf(args, '--json')) {
        const j = JSON.parse(v);
        const tasks = Array.isArray(j) ? j : j && typeof j === 'object' ? [j, ...(Array.isArray(j.tasks) ? j.tasks : [])] : [];
        for (const t of tasks) fromTask(t);
      }
    } else return null;
    return [...new Set(files.map((p) => p.trim()).filter(Boolean))];
  } catch {
    return null; // error-ignored: unread files, so the grant keeps its dialog
  }
}

/** OWNER-GRANT-LINE-1: the path-like words of an owner line (split on space, comma, quotes, brackets; end punctuation dropped). */
function lineFileWords(text) {
  return new Set(
    String(text ?? '')
      .split(/[\s,;"'`()[\]{}<>]+/)
      .map((w) => w.replace(/[.:!?]+$/, ''))
      .filter(Boolean),
  );
}

/**
 * OWNER-GRANT-LINE-1 (owner 17.12): true when the owner line names every task id the grant call acts on (at least one)
 * and every file it grants, each as a whole word written exactly as in the call. Such a line is the owner's mark for a
 * protected-file grant, so it passes without the dialog. A grant whose files are unreadable (a glob, a folder, a run-time
 * word, add --file) never counts. Never throws.
 */
function lineNamesGrant(text, call, protectedPaths = []) {
  try {
    const name = String(call?.name ?? '');
    const args = splitSaid((call?.args ?? []).map(String)).args.map(String);
    if (grantUnreadable(name, args, protectedPaths)) return false;
    const c = callIds(call);
    if (c.unreadable || !c.ids.length) return false;
    const files = grantFiles(name, args);
    if (!files || !files.length) return false;
    const ids = lineTokens(text);
    const words = lineFileWords(text);
    return c.ids.every((id) => namesId(ids, id)) && files.every((f) => words.has(f));
  } catch {
    return false; // error-ignored: the grant keeps its dialog
  }
}

/**
 * PHONE-PATH-1 (owner 17.12, the chat path for grants): true when the owner's line names every task id the grant acts
 * on, or one of the files it grants (a whole word, as written in the call), and the call's --reading names the task ids
 * (readingNamesGrantIds: readable files only). A line that names a file (not the task) passes only when the line or the
 * reading names every protected file the grant gives (r1, security M1). Such a grant passes on the line without the
 * dialog; a grant whose files are known only at run time never does. Never throws.
 */
function lineNamesGrantTask(text, call, protectedPaths = []) {
  try {
    if (!readingNamesGrantIds(call, protectedPaths)) return false;
    const name = String(call?.name ?? '');
    const args = splitSaid((call?.args ?? []).map(String)).args.map(String);
    const c = callIds(call);
    const ids = lineTokens(text);
    if (c.ids.length && c.ids.every((id) => namesId(ids, id))) return true;
    const files = grantFiles(name, args) ?? [];
    const words = lineFileWords(text);
    if (!files.some((f) => words.has(f))) return false;
    // r1 (security M1): a line that names one granted file is no mark for another: every protected file the grant gives
    // is named by the line or the reading (path or file name, case and slashes folded), as readingNamesGrant asks.
    const fold = (p) => String(p).trim().replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
    const named = new Set([...lineFileWords(fold(text)), ...lineFileWords(fold(readingOf(call)))].map(fold));
    return files.every((f) => {
      if (!editGrantsProtected(['--add-files', f], protectedPaths)) return true;
      const n = fold(f);
      return named.has(n) || named.has(n.split('/').pop());
    });
  } catch {
    return false; // error-ignored: the grant keeps its dialog
  }
}

/**
 * True when the value, read as a folder, lies above a protected entry of the list (lower case, as mergeGuard). An
 * any-folder entry (a bare name such as package.json or CLAUDE.md, or `**\/x`) can sit under every folder, so a value
 * with no dot in its last segment (it may be a folder: `src`, `packages`) holds one too (KS-S23, review gap#5 L1;
 * fails closed: an extensionless file only keeps its dialog).
 */
function folderHoldsProtected(n, list) {
  const dir = `${n.toLowerCase().replace(/\/+$/, '')}/`;
  if (dir === '/') return true; // the root holds everything
  const entries = list.map((b) => String(b ?? '').trim().replace(/\\/g, '/').toLowerCase()).filter(Boolean);
  if (entries.some((b) => b.startsWith(dir))) return true;
  const anyFolder = entries.some((b) => b.startsWith('**/') || !b.replace(/\/+$/, '').includes('/'));
  const last = dir.slice(0, -1).split('/').pop() ?? '';
  // PUSH-FRICTION-1 (P1-4): a value that is a regular file in the project (Makefile, Dockerfile, bin/ravenseat) is no
  // folder; an unknown path keeps the rule above.
  return anyFolder && !last.includes('.') && !projectFile(n);
}

/** PUSH-FRICTION-1 (P1-4): true when `rel` names a regular file in the project's tree (lib/projectRoot.js). Never throws. */
function projectFile(rel) {
  try {
    const path = require('node:path');
    const tree = require('../projectRoot.js').roots().tree;
    return Boolean(tree) && require('node:fs').statSync(path.resolve(tree, String(rel))).isFile();
  } catch {
    return false; // error-ignored: unknown, so read as a folder (fails closed)
  }
}

/**
 * OWNER-LINE-LLM-1 (M1, FR-132): true when the call's --reading names every task id a grant acts on (at least one) and
 * the grant's files can be read exactly (grantUnreadable false). r3: such a grant is a line owner call: it passes when
 * the reading names the protected files too (readingNamesGrant), else it is denied with that fix. Never throws.
 */
function readingNamesGrantIds(call, protectedPaths = []) {
  try {
    const reading = readingOf(call);
    if (reading == null) return false;
    const name = String(call?.name ?? '');
    const args = splitSaid((call?.args ?? []).map(String)).args.map(String);
    if (name !== 'edit' && name !== 'add') return false;
    if (grantUnreadable(name, args, protectedPaths)) return false;
    const c = callIds(call);
    if (c.unreadable || !c.ids.length) return false;
    const words = lineTokens(reading);
    return c.ids.every((id) => namesId(words, id));
  } catch {
    return false; // error-ignored: the grant keeps its dialog
  }
}

module.exports = {
  grantText,
  GRANT_TOKEN,
  ALWAYS_RULES,
  QUEUE_WORK_TOKEN,
  queueWorkNote,
  coveringGroup,
  answerGroup,
  keptRule,
  trustCall,
  unsafeNeighbour,
  CRITICAL,
  ASK_ID,
  bulkDecideBlocked,
  recommendedOwnerCall,
  editGrantsProtected,
  grantsProtected,
  grantDialogOn,
  GRANT_DIALOG_NOTE,
  grantUnreadable,
  grantFiles,
  lineFileWords,
  lineNamesGrant,
  lineNamesGrantTask,
  readingNamesGrantIds,
};
