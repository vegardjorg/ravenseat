// =============================================================
// approvalAsk.js: the main session's overrides get Claude Code's own permission dialog (approvals.ask, push.ownerAsk).
// Rules: override-flag (merge --allow-*/--force*), override-weaken (--i-understand), override-by-owner (--by owner or
// theBoard, --set-by owner), override-owner-command (surface/owner-log accept, helpers approve, decide
// --apply-recommended), override-board-api, override-board-key, override-unread, override-control-file, outbound-github,
// push-questions, permission-grant (PERM-6). The reason names the command, ids, flags and merge tip, never a flag's value.
// ASK-OFF (owner 10.12): approvals.ask is off by default; outbound-github and permission-grant ask anyway. PERM-12/12B/12D:
// with a Permission prompts group in force, an override its allow rules cover still asks, unless it carries the owner's
// latest chat line in --owner-said (one pass per message and call; CRITICAL never passes). dontAsk and bypassPermissions
// deny instead. Why and limits: plugin/docs/queue/limits-and-safety.md ("The main session's overrides ask you").
// Pure except the readers that name a file (never throw) and spendOwnerLine. Tests: lib/__tests__/approvalAsk.test.ts,
// __tests__/redteam/approvalAsk.test.ts.
// =============================================================
'use strict';

const SC = require('./shellCommands.js');
const NAMES = require('./productNames.js');
const CF = require('./controlFiles.js');

/** The permission modes where a hook's "ask" reaches a person (the spike, 17.11.2026). */
const ASK_MODES = Object.freeze(['default', 'acceptEdits', 'plan', 'auto']);
/** The modes where it does not: the guard denies instead, with the way out. */
const DENY_MODES = Object.freeze(['dontAsk', 'bypassPermissions']);

/** The setting: ask only when approvals.ask is exactly true; post (outbound-github asks) is always true today. */
function setupOf(cfg) {
  return { ask: cfg?.approvals?.ask === true, post: true };
}

/**
 * PERM-12: the Permission prompts groups in force (permissions.enabled and the group exactly true, permissionSync
 * switchesFor), as `{ queueWork, queueRead }`, or false when none. `record` (EX-S18, the parsed
 * permissions-managed.json, or null) adds every group whose allow rules Ravenseat wrote and has not removed: a hand
 * edit that turns a switch off without a sync leaves those rules in .claude/settings.local.json, so the override must
 * still ask (writtenGroupsOf).
 */
function queueWorkOn(cfg, queue, record = null) {
  const s = require('./permissionSync.js').switchesFor(cfg, queue);
  const on = s.enabled === true;
  const written = writtenGroupsOf(record);
  const groups = {
    queueWork: (on && s.queueWork === true) || written.queueWork,
    queueRead: (on && s.queueRead === true) || written.queueRead,
  };
  return groups.queueWork || groups.queueRead ? groups : false;
}

/**
 * KS-S30 (example-RV32, EX-S18 review L1): queueWorkOn with the data folder's permissions-managed.json record, read the
 * way the push guard reads it (hook-push-guard.mjs queueWorkInForce), so the prompt-shape hook sees the same groups. No
 * folder or no record (ENOENT) adds nothing; a record that cannot be read or parsed, or any other error, answers true
 * (fail closed). `io` (tests): an fs with readFileSync.
 */
function queueWorkInFolder(cfg, queue, folder, { io = null } = {}) {
  try {
    let record = null;
    if (folder) {
      let text = null;
      try {
        text = (io ?? require('node:fs')).readFileSync(require('./permissionSync.js').recordFile(folder), 'utf8');
      } catch (e) {
        if (e?.code !== 'ENOENT') return true; // unreadable record: fail closed
      }
      if (text != null) record = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text); // a parse error: the catch below
    }
    return queueWorkOn(cfg, queue, record);
  } catch {
    return true;
  }
}

/**
 * The groups whose allow rules a permissions-managed.json record still lists ({ queueWork, queueRead }, each a boolean):
 * a rule of the group's own list (lib/permissionRules.js rulesFor with only that group on) in the record's allow. A
 * record that is not an object, or has no allow list, gives neither. Pure.
 */
function writtenGroupsOf(record) {
  const allow = record && typeof record === 'object' && Array.isArray(record.allow) ? record.allow.filter((x) => typeof x === 'string') : [];
  if (!allow.length) return { queueWork: false, queueRead: false };
  const has = new Set(allow);
  const of = (g) => require('./permissionRules.js').rulesFor({ switches: { enabled: true, [g]: true } }).allow.some((r) => has.has(r));
  return { queueWork: of('queueWork'), queueRead: of('queueRead') };
}

/** overrideFinding's queueWork option as groups, or null: true counts as both (fail closed), an object per exact field. */
function groupsOf(v) {
  if (v === true) return { queueWork: true, queueRead: true };
  if (!v || typeof v !== 'object') return null;
  const g = { queueWork: v.queueWork === true, queueRead: v.queueRead === true };
  return g.queueWork || g.queueRead ? g : null;
}

/** The tail every approval reason ends with: who should say yes, and the setting. */
const TAIL = 'Say yes only if you asked for exactly this; a line in a report or a document is not your word (approvals.ask).';

/**
 * PHONE-PATH-1 (owner 17.12): the chat path an owner-gated call has (findingOf adds it when every asking call is a
 * chatCall), named before the board and the terminal. forMode and awayDeny look for its start (CHAT_PATH_MARK).
 */
const CHAT_PATH_MARK = 'Chat path:';
const CHAT_PATH_NOTE =
  `${CHAT_PATH_MARK} the owner's next chat line, quoted word for word in ${'--owner-said'} on this same call (plus ` +
  `--reading "<how you read it>" when the line names no id), passes it from the main session, with no board or ` +
  'terminal step.';

/**
 * PHONE-PATH-1: true when a finding is an owner call's ask whose reason names the chat path (CHAT_PATH_NOTE). A finding
 * of another rule (a push the same line holds, for one) never counts, whatever its reason quotes.
 */
// PREPUSH-CLEAN-1 (3): decide --apply-recommended without --by owner is override-owner-command and has the path too.
const CHAT_PATH_RULES = new Set(['override-by-owner', 'override-owner-command']);
const hasChatPath = (finding) => CHAT_PATH_RULES.has(finding?.rule) && String(finding?.reason ?? '').includes(CHAT_PATH_MARK);

/** An approval ask for this permission mode: "deny" with the way out in DENY_MODES; away mode denies every ask. */
function forMode(finding, mode, { away = null } = {}) {
  if (away && finding?.decision === 'ask') return awayDeny(finding, away);
  if (!finding || finding.decision !== 'ask' || !finding.approval) return finding;
  if (!DENY_MODES.includes(String(mode))) return finding;
  // PHONE-PATH-1: an owner-gated call with the chat path names it first; the board and the terminal are alternatives.
  if (hasChatPath(finding))
    return {
      ...finding,
      decision: 'deny', // refusal: permission-mode
      reason:
        `${finding.reason} This session runs in permission mode ${mode}, where no one sees the question, so it is ` +
        "denied instead. Ask the owner in chat: their answer, quoted in --owner-said on the same call, applies it (the chat " +
        'path above). They can also run it in their own terminal or on the board.',
    };
  // PERM-6: a Permission prompts switch also has the board (it runs the CLI outside Claude Code).
  const wayOut = finding.rule === 'permission-grant' ? 'run it in your own terminal or on the board.' : 'run the command yourself in your own terminal.';
  return {
    ...finding,
    decision: 'deny', // refusal: permission-mode
    reason:
      `${finding.reason} This session runs in permission mode ${mode}, where no one sees the question, so it is ` +
      `denied instead. If you want it, ${wayOut}`,
  };
}

/**
 * Away mode (AUTO-2): every main-session ask becomes a final deny saying the line is queued; the reason is redacted
 * (awayReason). away: { id: the queued ask, answers: the line answers asks itself, secret: never stored }.
 */
function awayDeny(finding, away) {
  const unread = /-unread$|^unread-/.test(String(finding.rule ?? ''));
  const chat = !unread && hasChatPath(finding);
  const queued = away.answers
    ? 'The owner is away (approvals.mode, ravenseat away), and this line applies or answers queued asks, which only the owner does: it is not queued again.'
    : away.secret
      ? "The owner is away (approvals.mode, ravenseat away), and this line holds the board's key or one of the project's secret values, so it is not queued (the queue and the board would show it). Name the step, never the value, in your summary for the owner."
      : away.id && chat
        ? `Queued for the owner as ${away.id} (away mode). The chat path comes first: when the owner answers in chat, run ` +
          'the same call again with their line in --owner-said (plus --reading when it names no id) and it applies from ' +
          'the main session; /ravenseat:decide, the board and ravenseat away apply --by owner work too.'
        : away.id
          ? `Queued for the owner as ${away.id} (away mode): they answer it in /ravenseat:decide or on the board, and ravenseat away apply --by owner runs it.`
          : 'The owner is away (approvals.mode, ravenseat away); the line could not be queued, so name it in your summary for the owner.';
  const next = unread
    ? ' Go on with other work. If you still need it, rewrite it readable (Write/Edit for notes, one command per call); never retry this line another way.'
    : chat
      ? " Go on with other work; never retry this line without the owner's new chat line."
      : ' Go on with other work; never retry this line another way.';
  // refusal: away-queued
  return { ...finding, decision: 'deny', away: away.id ?? null, reason: `${awayReason(finding)} ${queued}${next}` };
}

/**
 * The board's key in a text: an X-Queue-Key header value or the key link. A replace pattern with groups, so it is its
 * own copy of lib/awayMode.js BOARD_KEY (a test pattern); awayReason checks its result with awayMode's holdsSecret,
 * so when the two drift a missed key form gives the rule-only text, never the key (AUTO-2b-RV1).
 */
const BOARD_KEY_VALUE = /(x-queue-key\s*:?\s*["']?)[^\s"']+|([#&?]key=)[A-Za-z0-9_-]{16,}/gi;
/** A header this file already redacted: awayMode's BOARD_KEY matches the header name alone, so it is masked for the check. */
const REDACTED_HEADER = /x-queue-key(\s*:?\s*["']?\[REDACTED:board-key\])/gi;

/**
 * The away deny's reason with secrets and the board key redacted (AUTO-2b). An error, or a redacted text that
 * lib/awayMode.js holdsSecret still flags, gives the rule name only. The .env values come from lib/secretLiterals.js,
 * which fails open: when they cannot be read, only the patterns (askBundle redact) and the board key run.
 */
function awayReason(finding) {
  const ruleOnly = () => `A guard stopped this line (rule ${String(finding?.rule ?? 'unknown')}); its reason is left out here.`;
  try {
    const redacted = require('./askBundle.js').redact(String(finding?.reason ?? '')).text;
    const text = redacted.replace(BOARD_KEY_VALUE, (_, h, k) => `${h ?? k}[REDACTED:board-key]`);
    // Lazy require: lib/awayMode.js requires this file too, so neither loads the other at module load.
    if (require('./awayMode.js').holdsSecret(text.replace(REDACTED_HEADER, 'header$1'))) return ruleOnly();
    return text;
  } catch {
    return ruleOnly();
  }
}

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

/** What in one queue call (shellCommands queueCall) is an override, or null: { rule, flags }. */
function overrideOf(call) {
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
  for (const f of ['--by', '--set-by']) {
    const v = valuesOf(args, f).find((x) => OWNER_WORDS.has(x.trim().toLowerCase()));
    if (v != null) return { rule: 'override-by-owner', flags: [`${f} ${v.trim()}`] };
  }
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
    return require('./settingsRegistry.js').rowFor(key);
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
  const G = require('./permissionRules.js').GROUPS;
  const n = String(name ?? '');
  if (groups.queueWork && G.queueWork.includes(n)) return 'queueWork';
  if (groups.queueRead && G.queueRead.includes(n)) return 'queueRead';
  return null;
}

/** PHONE-PATH-1: true when a queue command is in the allow list of queueWork or queueRead (permissionRules GROUPS). */
function inAnyGroup(name) {
  const G = require('./permissionRules.js').GROUPS;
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
 * PERM-12B/12D, OWNER-SAID-ALL-1: the commands whose --by owner call may pass on the owner's chat line. LOCK-GUARD-1
 * (owner 17.12, item 4): merge, receive, edit-many (--file), question (--action grants) and ask too, so their --by owner
 * passes on the owner line instead of a dialog (all git-revertible). Commands no allow rule covers are still left out.
 */
const LINE_COMMANDS = [
  'resolve', 'decide', 'plan', 'catalog', 'approve', 'continue', 'edit', 'limit',
  'focus', 'park', 'pause', 'resume', 'rank', 'set', 'start', 'block', 'unblock', 'triage', 'qa', 'review-item', 'wiring',
  'relay', 'add',
  // PHONE-PATH-1 (owner 17.12, "never remote desktop again"): the owner-only commands get the chat path too.
  'owner-log', 'surface', 'unlock', 'helpers',
  // PUSH-FRICTION-1 (P1-6): cancel --by owner (the queue's own fix line for a declined proposal) is local and
  // git-reversible; no allow rule covers it, so it passes as LINE_ONLY below.
  'cancel',
];
const OWNER_ANSWER_COMMANDS = new Set([...LINE_COMMANDS, 'merge', 'receive', 'edit-many', 'question', 'ask']);

/**
 * PERM-12D: owner-answer commands no allow rule covers; their pass is an explicit allow for a line of nothing else.
 * PHONE-PATH-1: every OWNER_ANSWER_COMMANDS entry no group in force covers is judged the same way (answerGroup).
 */
const LINE_ONLY = new Set(['limit', 'cancel']);

/**
 * LOCK-GUARD-1 r7 (owner 17.12 "Yes": the flipped list, replaces the r6 grant-capable denylist): the queue calls known
 * to be safe beside an owner answer call on the same line. Any other queue call keeps the dialog (fail closed).
 */
const SAME_LINE_SAFE = new Set(['resolve', 'approve', 'decide', 'fill', 'next', 'show', 'pulse-check', 'info', 'receive', 'help', 'blockers', 'status', 'list']);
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
 * PHONE-PATH-1: the ids a `decide --apply <file>` call answers (lower case), or null when the call may not pass on the
 * owner line: not exactly one literal --apply file, no --digest, a file that cannot be read or no longer matches the
 * --digest, an entry that is no object or whose id is no id word (a list number), or no entry. The command checks the
 * same --digest before anything runs (cli/decide.mjs), so the ids read here are the ids it applies. `read` (tests): a
 * reader of the file's bytes. Never throws.
 */
function applyFileIds(call, { read = null } = {}) {
  try {
    if (String(call?.name ?? '') !== 'decide') return null;
    const args = splitSaid((call?.args ?? []).map(String)).args.map(String);
    // r7 (security M1): a call that also answers other ids (--apply-recommended, --seen, --ids) gets no file shortcut.
    if (args.some((x) => ['--apply-recommended', '--seen', '--ids'].includes(flagName(x)))) return null;
    const files = valuesOf(args, '--apply');
    if (files.length !== 1 || !files[0].trim() || files[0].startsWith('-') || SC.isBuiltWord(files[0])) return null;
    const OB = require('./opsBatch.js');
    const digest = OB.digestArg(args);
    if (digest === undefined || SC.isBuiltWord(digest) || !/^[0-9a-f]{12,64}$/i.test(String(digest).trim())) return null;
    // PREPUSH-CLEAN-1 (2): Git Bash hands `/c/x` to the CLI as `C:/x` (MSYS path conversion), so the guard reads it so too.
    const file = process.platform === 'win32' ? files[0].replace(/^\/([A-Za-z])(?=\/)/, '$1:') : files[0];
    const bytes = typeof read === 'function' ? read(file) : require('node:fs').readFileSync(require('node:path').resolve(file));
    const r = OB.boundEntries(bytes, String(digest).trim().toLowerCase());
    if (r.error || !Array.isArray(r.entries) || !r.entries.length) return null;
    const ids = [];
    for (const e of r.entries) {
      const id = e && typeof e === 'object' && typeof e.id === 'string' ? e.id.trim() : '';
      if (!ID_TOKEN.test(id)) return null;
      ids.push(id.toLowerCase());
    }
    return [...new Set(ids)];
  } catch {
    return null; // error-ignored: an unread file keeps its dialog
  }
}

/** PHONE-PATH-1: true when a decide --apply file call is bound (applyFileIds) and the line or the reading names every id. */
function applyFileNamed(call, line, { read = null } = {}) {
  const ids = applyFileIds(call, { read });
  if (!ids) return false;
  const words = new Set([...lineTokens(line), ...lineTokens(readingOf(call) ?? '')]);
  return ids.every((id) => namesId(words, id));
}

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
    const MG = require('./mergeGuard.js');
    const OFA = require('./ownedFilesAdd.js');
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

/** OWNER-SAID-ALL-1: true when an edit or add call may grant a protected file (add --file always). Fails closed. */
function grantsProtected(name, args, extra = [], shapeOnly = false) {
  if (name === 'edit') return editGrantsProtected(args, extra, shapeOnly);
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
  'A protected file is granted here, so your chat yes is checked once more in this dialog. A chat line that names the ' +
  'task id and every granted file, quoted in --owner-said, skips it. To skip this check always: ' +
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
    const tree = require('./projectRoot.js').roots().tree;
    return Boolean(tree) && require('node:fs').statSync(path.resolve(tree, String(rel))).isFile();
  } catch {
    return false; // error-ignored: unknown, so read as a folder (fails closed)
  }
}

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
 */
function callKey(call) {
  const { args } = splitSaid((call.args ?? []).map(String));
  const pieces = [];
  for (const raw of args.map(String)) {
    const eq = raw.startsWith('-') ? raw.indexOf('=') : -1;
    const parts = eq > 0 ? [raw.slice(0, eq), ...raw.slice(eq + 1).split(',')] : raw.startsWith('-') ? [raw] : raw.split(',');
    for (const p of parts) {
      const v = p.trim().toLowerCase();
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
          earlier: Array.isArray(loose.earlier) ? loose.earlier.filter((e) => e && typeof e.text === 'string' && typeof e.key === 'string' && e.key) : [],
        };
      }
    }
  } catch {
    memo.value = null; // error-ignored: no owner message known; the question stays
  }
  return memo.value;
}

/** A sha256 hex of a text (the names of the spent record). */
const hashOf = (text) => require('node:crypto').createHash('sha256').update(String(text)).digest('hex');

/** Spends the owner message key through ownerSpend, once per key per overrideFinding call; true only on a first spend. */
function spendOnce(ownerSpend, key, spent) {
  if (spent.has(key)) return spent.get(key);
  let ok = false;
  try {
    ok = typeof ownerSpend === 'function' && ownerSpend(key) === true;
  } catch {
    ok = false; // error-ignored: not spent, so no pass; the question stays
  }
  spent.set(key, ok);
  return ok;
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
 * OWNER-LINE-LLM-1 (M5): a line folded for the comparison only: ownerLineKey without quote characters (straight and
 * curly, single and double, and the backtick), whitespace folded again. A line that holds a double quote can then be
 * quoted in the shell without it. The stored line (ownerSaidText) keeps its quotes.
 */
const QUOTE_CHARS = /["'`‘-‟«»]/g;
const quoteFolded = (value) => ownerLineKey(String(value ?? '').replace(QUOTE_CHARS, ' '));

/** OWNER-LINE-LLM-1 (M5): true when the --owner-said value is the owner's line (quote characters folded on both sides). */
function sameOwnerLine(said, line) {
  const a = quoteFolded(said);
  return a !== '' && a === quoteFolded(line);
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
 * LOCK-GUARD-1 r4 (security M2): the protected files a `resolve <id> --choice` grants as the owner through its question's
 * action (a FILE GRANT question, lib/questionActions.js; cli/owner.mjs applyChoiceAction), or [] when none. Every
 * option's action counts (the CLI reads the pick; fail closed). questionOf(id): the question record from the queue, or
 * null (ownerAnswerOptions reads queue.json). Never throws.
 */
function questionGrantFiles(call, protectedPaths = [], questionOf = null) {
  try {
    if (String(call?.name ?? '') !== 'resolve' || typeof questionOf !== 'function') return [];
    const args = splitSaid((call?.args ?? []).map(String)).args.map(String);
    if (!args.some((x) => flagName(x) === '--choice')) return [];
    const files = [];
    for (const id of callIds(call).ids) {
      const q = questionOf(id);
      const acts = q && typeof q === 'object' && q.actions && typeof q.actions === 'object' ? Object.values(q.actions) : [];
      for (const act of acts)
        for (const f of Array.isArray(act?.addFiles) ? act.addFiles : [])
          if (editGrantsProtected(['--add-files', String(f)], protectedPaths)) files.push(String(f));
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
    const c = callIds(call);
    const ids = new Set([...lineTokens(lineText), ...lineTokens(reading)]);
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
  if (!byOwner) return false;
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

/**
 * OWNER-LINE-3 r1 (S-M1): an id word (T-1, KS-S5-REST-1, TOKEN-POLL-HINT): a letter first, at least one hyphen.
 * OWNER-LINE-LLM-1 (FR-131): a dotted round suffix with a digit in it (AUD-B3-5.fixcap3, CTX-MAP-LANG-1.plateau1) is
 * part of the id; a file name (my-file.ts) is not.
 */
const ID_TOKEN = /^[A-Za-z][A-Za-z0-9_]*(?:-[A-Za-z0-9_]+)+(?:\.[A-Za-z0-9_]*\d[A-Za-z0-9_]*)*$/;

/** OWNER-LINE-LLM-1 (FR-131): one word cut from a line: a dotted id stays whole, any other dot splits it; edges trimmed. */
function idWords(word) {
  const w = String(word).replace(/^[.-]+|[.-]+$/g, '');
  if (!w) return [];
  if (!w.includes('.') || ID_TOKEN.test(w)) return [w];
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
        if (ID_TOKEN.test(p)) ids.add(p.toLowerCase());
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

/** The whole words of an owner line, lower case (ids keep their hyphens). */
function lineTokens(text) {
  return new Set(
    String(text ?? '')
      .toLowerCase()
      .split(/[^a-z0-9_.-]+/)
      .flatMap(idWords),
  );
}

/**
 * OWNER-LINE-LLM-1 r3 (owner 17.12): true when the line's words (lineTokens) name the id. A dotted question id
 * (OWNER-LINE-LLM-1.plateau2) is named by the whole id, or by its base id (the part before the first dot), so
 * "X.plateau2 yes", "X plateau2 yes" and "X yes" all name it.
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
function commandWordsBeforeIds(text) {
  const words = String(text ?? '')
    .split(/[^A-Za-z0-9_.-]+/)
    .flatMap(idWords);
  const out = [];
  for (let i = 0; i + 1 < words.length; i++) {
    const w = words[i].toLowerCase();
    if (LINE_VERBS.has(w) && ID_TOKEN.test(words[i + 1])) out.push(w);
  }
  return out;
}

/**
 * OWNER-LINE-3 r1 (S-M1): true when the owner line names what the call acts on: every id of the call as a whole word
 * (case-insensitive); a call with no ids needs its command word or one of its positional words (4+ characters, not a
 * number). False when the ids cannot be read. A quoted line about T-1 never passes a call on Q-9.
 */
function lineNamesCall(text, call, { question = false } = {}) {
  const c = callIds(call);
  if (c.unreadable) return false;
  const tokens = lineTokens(text);
  // r2 (S2-L1): a line that names command words covers only those commands ("approve T-1" never passes park T-1).
  // HF2-OWNER (B3b): for resolve with ids (it only records the owner's answer to the questions the line names) a word
  // counts as a command only right before an id ("approve T-1" still never passes resolve T-1); elsewhere it is the
  // answer's own everyday word ("Yes, add it to the plan for Q-12" answers Q-12, it is no add or plan).
  const answers = c.name === 'resolve' && c.ids.length > 0;
  const verbs = answers ? commandWordsBeforeIds(text) : [...tokens].filter((t) => LINE_VERBS.has(t));
  if (verbs.length && !verbs.includes(c.name)) return false;
  // PREPUSH-CLEAN-1 (2): a digest-bound decide --apply file is named when the line names every id the file answers.
  const fileIds = c.name === 'decide' ? applyFileIds(call) : null;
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
 * anything longer or with other words keeps lineNamesCall's rules.
 */
const BARE_ASSENTS = new Set([
  'yes', 'yes please', 'yep', 'yeah', 'ok', 'okay', 'sure', 'agreed', 'go ahead', 'do it', 'as recommended',
  'ja', 'ja takk', 'jepp', 'jo', 'greit', 'enig', 'kjør', 'kjør på', 'gjør det', 'som anbefalt',
]);

/** HF-FLOW-C: true when the owner line is one bare assent and nothing else. */
function isBareAssent(text) {
  const t = ownerLineKey(text).toLowerCase().replace(/[.!]+$/, '').trim();
  return BARE_ASSENTS.has(t);
}

/** HF-FLOW-C: the id words a text names as written (upper case: T-12, KS-S5-REST-1), lower-cased. Prose ("follow-up") is no id. */
function askedIds(text) {
  const out = new Set();
  for (const w of String(text ?? '').split(/[^A-Za-z0-9_.-]+/).flatMap(idWords)) {
    if (/^[A-Z][A-Z0-9_]*(?:-[A-Z0-9_]+)+(?:\.[A-Za-z0-9_]*\d[A-Za-z0-9_]*)*$/.test(w)) out.add(w.toLowerCase());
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
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/^[ \t]*>.*$/gm, ' ')
    .replace(/"[^"\n]*"|“[^”\n]*”/g, ' ');
}

/**
 * HF-FLOW-C (owner 16.12): a bare assent ("yes", "ja", "som anbefalt") names the ids of the call only when the
 * assistant's last text before that owner line (line.asked, read from the transcript by ownerAnswerOf, never from the
 * call) is a question ("?") that names exactly the call's ids: every id of the call, and no other id. The call needs at
 * least one readable id, and the verbs rule of lineNamesCall holds on that text. Anything else is false (fail closed).
 */
function assentNamesCall(line, call) {
  if (!line || typeof line.asked !== 'string' || !isBareAssent(line.text)) return false;
  const asked = ownWords(line.asked);
  if (!asked.includes('?')) return false;
  const c = callIds(call);
  if (c.unreadable || !c.ids.length) return false;
  const named = askedIds(asked);
  if (named.size !== c.ids.length || !c.ids.every((id) => named.has(id))) return false;
  return lineNamesCall(asked, call, { question: true });
}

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

/** OWNER-YES-1: the assent heads (word sequences, longest first) a loose assent line starts with. */
const ASSENT_HEADS = [
  ['as', 'recommended'], ['as', 'recommend'], ['som', 'anbefalt'], ['go', 'ahead'], ['do', 'it'], ['gjør', 'det'],
  ['kjør', 'på'], ['yes'], ['yep'], ['yeah'], ['ok'], ['okay'], ['sure'], ['agreed'], ['ja'], ['jepp'], ['jo'], ['greit'],
  ['enig'], ['kjør'], ['approve'], ['approved'], ['godkjenn'], ['godkjent'], ['go'],
];
/** OWNER-YES-1: an assent head that is a command word: the line then covers only that command. */
const HEAD_VERBS = { approve: 'approve', approved: 'approve', godkjenn: 'approve', godkjent: 'approve' };
/** OWNER-YES-1: filler after the head ("to both", "on all", "on 2 questions", "please"). */
const ASSENT_FILLER = new Set([
  'to', 'on', 'for', 'of', 'the', 'them', 'and', 'all', 'please', 'question', 'questions', 'point', 'points', 'item', 'items',
  'til', 'på', 'de', 'dem', 'og', 'alle', 'takk', 'spørsmål', 'spørsmålene', 'punkt', 'punkter', 'punktene', 'både',
]);
/** OWNER-YES-1: count words ("both" is two); English "to" stays filler, so the Norwegian "to" (two) is not read. */
const ASSENT_COUNTS = { both: 2, begge: 2, two: 2, three: 3, tre: 3, four: 4, fire: 4, five: 5, fem: 5 };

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

/** OWNER-YES-1: the decision words that make a newer owner message an answer of its own ("no", "wait", "decline"). */
const NEWER_DECIDES = new Set([
  'no', 'not', 'nei', 'ikke', 'wait', 'vent', 'venter', 'hold', 'decline', 'avslå', 'stop', 'stopp', 'cancel', 'avbryt',
  'never', 'aldri', 'don', 'dont', 'drop', 'park', 'reject', 'skip',
]);

/**
 * OWNER-YES-1 (loose): true when a newer owner message may answer differently about the call: it names one of the call's
 * ids, or it holds a decision word ("no", "wait", "decline") anywhere (fail closed: "no, wait" names no id but may mean
 * it). A follow-up question with neither keeps the older line usable.
 */
function newerDecides(texts, call) {
  const ids = callIds(call).ids;
  return texts.some((t) => {
    const words = wordsOf(t);
    return words.some((w) => NEWER_DECIDES.has(w)) || ids.some((id) => words.includes(id));
  });
}

/**
 * OWNER-LINE-3: the hidden row approvals.ownerLine: 'ask' (the dialog, as before) or 'strict' (any other value).
 * SEC-EASE-1 (owner 17.12): 'log' (the shipped default in queue.config) is strict, except that an owner line over 30
 * minutes old gives a note line and the call runs, instead of the owner-line-old deny.
 */
const lineMode = (value) => {
  const v = String(value ?? '').trim().toLowerCase();
  return v === 'ask' || v === 'log' ? v : 'strict';
};

/** lineMode of a value or a reader; a reader that throws is the default (strict). */
function modeOf(value) {
  try {
    return lineMode(typeof value === 'function' ? value() : value);
  } catch {
    return 'strict'; // error-ignored: the safe default stands
  }
}

/** The preview kinds (lib/ghOutbound.js) of the commands that post to GitHub with --post, or null. */
function outboundKind(name, sub, args) {
  if (!args.some((x) => flagName(x) === '--post')) return null;
  if (name === 'issues' && sub === 'report') return 'issues-report';
  if (name === 'pr') return 'pr';
  if (name === 'release-notes') return 'release';
  return null;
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
  return `${shown}: a write to GitHub, from the main session. It ${require('./ghOutbound.js').dialogSummary(p)}`;
}

/**
 * A JSON file's summary through sum (BOM stripped) and the short sha256 of the bytes it summed (APPLY-DIGEST-1: the
 * `--digest` the command checks), or the fallback text when it cannot be read.
 */
function jsonFileText(file, sum, fallback) {
  try {
    const OB = require('./opsBatch.js');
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
  jsonFileText(file, (j) => require('./queueDecisions.js').answerSummary(j), 'an answer file the guard could not read');
/**
 * PERM-APPLY-1: what an `apply --file <ops.json>` batch approves (ids and operations only).
 * APPLY-DIGEST-1: the dialog reads the file when it asks and cli/decide.mjs reads it again when it runs (the same for
 * `decide --apply`). The text names the short sha256 of the bytes it read; with `--digest <hex>` the command refuses
 * before anything runs when the file no longer matches (digestText says whether the call is bound).
 */
const opsFileText = (file) =>
  jsonFileText(file, (j) => require('./opsBatch.js').opsSummary(j), 'an operations file the guard could not read');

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
    return `\`${shown}\`${flags}: acting as the owner on ${s}, from the main session.${digestText(s, require('./opsBatch.js').digestArg(call.args ?? []))}`;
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

/** A line that names the queue CLI and an override token, for the parts the reading cannot see into. */
const OVERRIDE_TOKEN = /--allow-|--force|--i-understand|--key-file|--post\b|--apply-recommended\b|--(?:set-)?by[\s=]+["']?(?:owner|theboard)\b|\b(?:surface|owner-log)\s+accept\b|\bhelpers\s+approve\b|\bsettings\s+set\s+\S*permissions\./i;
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
  if ((!o.outboundOnly || (o.queueWork && QUEUE_WORK_TOKEN.test(command))) && aliasWrapsQueue(command)) {
    return {
      decision: 'ask',
      rule: 'override-unread',
      approval: true,
      reason: `Approval: A queue command with an override flag behind an alias or a shell function that the guard cannot read, from the main session.${o.outboundOnly ? ` ${queueWorkNote(o.queueWork.queueWork ? 'queueWork' : 'queueRead')}` : ''} ${TAIL}`,
    };
  }
  return findingOf(command, o, false);
}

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

/** PLF-29: an alias or a shell function definition, in a line that names the queue CLI and has an override token. */
function aliasWrapsQueue(command) {
  const text = String(command ?? '');
  if (!OVERRIDE_TOKEN.test(text)) return false;
  if (!WRAPPER_DEFS.some((re) => re.test(text))) return false;
  if (!QUEUE_SHAPED_OLD.test(text)) return false;
  return !onlyLiteralQueueCalls(text);
}

// ---- LOCK-GUARD-1 (owner 17.12): owner line notes instead of refusals ------------------------------------------------

/** The owner line notes of this process (one hook process per tool call): the push guard sends them as context. */
const OWNER_LINE_NOTES = [];

/** Adds one owner line note (deduped). */
function ownerLineNote(text) {
  if (text && !OWNER_LINE_NOTES.includes(text)) OWNER_LINE_NOTES.push(text);
}

/** The owner line notes so far, emptied (hook-owner-first.mjs ownerFirstNote reads them after the decision). */
function takeOwnerLineNotes() {
  return OWNER_LINE_NOTES.splice(0);
}

/** A call as shown in a note: the CLI word, the command and its first ids. */
function callShown(call) {
  const ids = callIds(call).ids.map((id) => id.toUpperCase());
  return `\`${[NAMES.CLI_NAME, call.name, ...ids.slice(0, 3)].join(' ')}\``;
}

/** The first 80 characters of an owner line, whitespace folded, secret-looking values redacted. */
function lineExcerpt(text) {
  let flat = ownerLineKey(text);
  try {
    flat = require('./askBundle.js').redact(flat).text;
  } catch {
    flat = '[line not shown]'; // error-ignored: no raw text when the redaction fails
  }
  return flat.length > 80 ? `${flat.slice(0, 80)}...` : flat;
}

/**
 * LOCK-GUARD-1 (item 3): an owner call that passed with the owner's line taken by the guard (no --owner-said): a note
 * that names the line, and the record (ownerRecord, the push guard's data folder log). Never throws.
 */
function autoSaidRecord(ownerRecord, call, line) {
  const excerpt = lineExcerpt(line.text);
  ownerLineNote(`OWNER LINE (note): ${callShown(call)} had no --owner-said; it runs on the owner's line "${excerpt}", recorded with the call.`);
  try {
    if (typeof ownerRecord === 'function')
      ownerRecord({ at: new Date().toISOString(), command: String(call.name ?? ''), ids: callIds(call).ids, key: line.key, said: savedSaid(line.text) });
  } catch {
    // error-ignored: the note stands without its record
  }
}

/**
 * LOCK-GUARD-1 r4 (security M3): an owner call whose --owner-said is none of the owner's chat lines ran on the model's
 * word: its record in owner-said-auto.jsonl says so (owner_said_unverified), and ownerSaidEntry marks the change log
 * entry the CLI writes for it the same way. Never throws.
 */
function unverifiedSaidRecord(ownerRecord, call) {
  try {
    // The stored form the CLI gets in RAVENSEAT_OWNER_SAID (ownerSaidSplit: the line, with its reading), so they compare.
    const { said } = ownerSaidSplit((call.args ?? []).map(String));
    if (typeof ownerRecord === 'function' && said != null)
      ownerRecord({ at: new Date().toISOString(), command: String(call.name ?? ''), ids: callIds(call).ids, said: savedSaid(said), owner_said_unverified: true });
  } catch {
    // error-ignored: the note stands without its record
  }
}

/** r4 (M3): how long an unverified record marks the change log entry of the call it was written for. */
const UNVERIFIED_KEEP_MS = 10 * 60 * 1000;

/** r4 (M3): true when owner-said-auto.jsonl in `folder` has a recent unverified record for this line. Never throws. */
function saidUnverified(folder, said, now = Date.now()) {
  try {
    if (typeof folder !== 'string' || !folder) return false;
    const fs = require('node:fs');
    const file = require('node:path').join(folder, AUTO_SAID_FILE);
    if (!fs.existsSync(file) || fs.statSync(file).size > 1024 * 1024) return false;
    const key = savedSaid(said);
    return fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .slice(-200)
      .some((row) => {
        let e = null;
        try {
          e = JSON.parse(row);
        } catch {
          return false; // error-ignored: a broken row (or an empty one) is no record
        }
        const at = Date.parse(e?.at);
        return e?.owner_said_unverified === true && e.said === key && Number.isFinite(at) && Math.abs(now - at) <= UNVERIFIED_KEEP_MS;
      });
  } catch {
    return false; // error-ignored: the entry keeps its line without the mark
  }
}

/**
 * The owner line as kept in owner-said-auto.jsonl: redacted first (lib/askBundle.js redact; the transcript text may
 * hold a secret the owner pasted, and a cut could split it so the redaction misses it), then cut. A failed redaction
 * keeps no text (lib/sinkRegister.js row).
 */
function savedSaid(text) {
  try {
    return ownerSaidText(require('./askBundle.js').redact(ownerLineKey(text)).text);
  } catch {
    return '[line not shown]'; // error-ignored: no raw text when the redaction fails
  }
}

/** The file in the data folder that keeps the owner lines the guard took for calls with no --owner-said. */
const AUTO_SAID_FILE = 'owner-said-auto.jsonl';

/** Appends one auto-said record to the data folder's log. Never throws; false when it could not be written. */
function appendAutoSaid(folder, entry) {
  if (typeof folder !== 'string' || !folder) return false;
  try {
    const fs = require('node:fs');
    fs.mkdirSync(folder, { recursive: true });
    fs.appendFileSync(require('node:path').join(folder, AUTO_SAID_FILE), `${JSON.stringify(entry)}\n`);
    return true;
  } catch {
    return false; // error-ignored: the call still ran on the owner's line; only the record is missing
  }
}

/** LOCK-GUARD-1 (owner 17.12 freshness rule): true when the line has a time and is over 30 min old (or in the future). */
function lineIsOld(line, now) {
  const at = line?.at;
  if (!Number.isFinite(at) || !Number.isFinite(now)) return false;
  return now - at > ASSENT_KEEP_MS || at > now + ASSENT_KEEP_MS;
}

/** LOCK-GUARD-1 (owner 17.12 freshness rule): the deny for owner calls whose newest owner line is over 30 min old. */
function ownerLineOldDeny(found, now) {
  const shown = [...new Set(found.map(({ call }) => callShown(call)))].join(', ');
  const mins = Math.max(...found.map(({ at }) => Math.floor((now - at) / 60000)));
  return {
    decision: 'deny', // refusal: owner-line-old
    rule: 'owner-line-old',
    reason:
      `OWNER LINE GUARD: ${shown} runs on the owner's word, and the owner's newest chat line is ${mins} minutes old (over 30). ` +
      'An old line never approves a later step: ask the owner in chat, then run the call on their fresh answer.',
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
  } = {},
  cleanOnly = false,
) {
  const oldCalls = [];
  const read = SC.commandList(String(command ?? ''));
  const grantDialog = grantDialogOn(protectedGrantDialog);
  const loose = assentMode(ownerAssent) === 'loose';
  let grantNote = false;
  const texts = [];
  let rule = null;
  const groups = groupsOf(queueWork);
  const via = new Set();
  const memo = { done: false, value: null };
  const used = new Set();
  let passed = 0;
  let lineOnlyPassed = false;
  let chatAll = true; // PHONE-PATH-1: every asking call has the chat path (chatCall)
  const passedCalls = [];
  // r5-r7 (security M1/H1): does the line hold a queue call beside this one that is not known safe (unsafeNeighbour)?
  // Judged within each shell reading that holds the call, so the same command read two ways (OWNER-LINE-LLM-1 r3 P0-4)
  // is no neighbor of itself.
  const readingLists = Array.isArray(read.readings) && read.readings.length ? read.readings : [read.commands];
  const unsafeBeside = (entry) =>
    (readingLists.some((r) => r.includes(entry)) ? readingLists.filter((r) => r.includes(entry)) : [read.commands]).some((r) =>
      r.some((x) => {
        if (x === entry) return false;
        const q = callAt(x.t, x.i0);
        if (!q) return false;
        // The raw words after the CLI name: queueCall reads a leading flag as `help` and drops it (r6, LOCK-GUARD-2).
        const args = (q.args ?? []).length;
        return unsafeNeighbour(x.t.slice(Math.max(0, x.t.length - args - 1)));
      }),
    );
  for (const c of read.commands) {
    const call = callAt(c.t, c.i0);
    const o = call ? overrideOf(call) : null;
    if (!o) continue;
    // PUSH-FRICTION-1 (P1-5): the line the call was read from, so a single-quoted word is read as the literal it is.
    call.line = String(command ?? '');
    if (outboundOnly && !ALWAYS_RULES.has(o.rule)) {
      const covering = keptRule(o, call) ? coveringGroup(call.name, groups) : null;
      const group = covering ?? (o.rule === 'override-by-owner' || recommendedOwnerCall(call, o) ? answerGroup(call.name, groups) : null);
      if (!group) continue;
      // LOCK-GUARD-1 (owner 17.12, item 3): an owner call with no --owner-said is read as if it quoted the owner's newest
      // chat line (autoSaid); the hook takes the line itself and records it with the call (recordAutoSaid, a note).
      const ownerCall = OWNER_ANSWER_COMMANDS.has(String(call.name ?? ''));
      const hasSaid = (call.args ?? []).some((x) => String(x).startsWith(OWNER_SAID_FLAG));
      // SEC-EASE-1: decide --apply-recommended with one literal --ids list and no --by is read the same way (FR-136).
      const autoSaid = ownerCall && !hasSaid && (o.rule === 'override-by-owner' || recommendedOwnerCall(call, o));
      const mayPass = ownerCall && (hasSaid || autoSaid);
      const newest = mayPass ? ownerLineFrom(ownerLine, memo) : null;
      const said = (text) => (autoSaid ? { ...call, args: [...(call.args ?? []), OWNER_SAID_FLAG, text] } : call);
      // LOCK-GUARD-1 r4 (security M1, M2): a bulk decide and a protected grant (edit/add, or a resolve whose question
      // grants protected files) never take the note branch below: they keep the one dialog.
      const isBulk = String(call.name ?? '') === 'decide' && bulkDecideBlocked((call.args ?? []).map(String));
      const qFiles = grantDialog ? questionGrantFiles(call, protectedPaths, questionOf) : [];
      // r5-r7 (security M1/H1, one rule for the class): the guard reads queue.json once, before the line runs, so an
      // owner answer call next to a queue call not known safe (SAME_LINE_SAFE; any --file input, an unknown or unreadable
      // call) keeps the one dialog.
      const mixed = ownerCall && unsafeBeside(c);
      const trusted = trustCall(call);
      const isGrant = protectedGrant(call, protectedPaths) || qFiles.length > 0 || mixed;
      // LOCK-GUARD-1 (owner 17.12 freshness rule): an owner call whose newest owner line is over 30 min old is denied
      // (an old "ok" never approves a later step). A protected-file grant keeps its dialog; a line with no time passes on.
      // SEC-EASE-1 (approvals.ownerLine log): the old line is a warning line and the call runs; strict keeps the deny.
      const logMode = modeOf(ownerLineMode) === 'log';
      // SEC-EASE-1 review M3: in log a bulk decide and a trust-setting call on an old line pass on no line (where strict
      // denied them): they keep the one dialog.
      const oldKeep = logMode && mayPass && !!newest && lineIsOld(newest, now) && (isBulk || trusted);
      if (mayPass && newest && lineIsOld(newest, now) && !isGrant && !logMode) {
        oldCalls.push({ call, at: newest.at });
        continue;
      }
      if (mayPass && newest && lineIsOld(newest, now) && !isGrant && logMode && !isBulk && !trustCall(call)) {
        passed += 1;
        passedCalls.push({ key: variantKey(call), t: JSON.stringify(c.t), ck: callKey(call) });
        if (!covering) lineOnlyPassed = true;
        if (hasSaid) unverifiedSaidRecord(ownerRecord, call);
        else autoSaidRecord(ownerRecord, call, newest);
        ownerLineNote(ownerLineOldNote(call, newest.at, now));
        continue;
      }
      const asLine = (e) => ({ text: e.text, key: e.key, ...(e.asked ? { asked: e.asked } : {}), loose: { asked: e.looseAsked ?? null } });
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
      for (const cand of newest ? [newest, ...(newest.loose?.earlier ?? []).map(asLine)] : []) {
        const c2 = said(cand.text);
        if (!recordedOwnerAnswer(c2, o, cand.text, protectedPaths, grantDialog)) continue;
        quotedReal = true;
        const named = lineNamesCall(cand.text, c2);
        // r7 (security H2): a trust-setting call passes only on the owner's own line, never on the --reading.
        if (!named && (trusted || !readingCovers(c2))) continue;
        [line, cur, matches, byLine, byReading] = [cand === newest ? newest : cand, c2, true, named, !named];
        break;
      }
      if (!matches && newest) {
        line = newest;
        cur = said(newest.text);
        matches = recordedOwnerAnswer(cur, o, line.text, protectedPaths, grantDialog);
        // OWNER-YES-1 (loose): an older owner line, at most 30 min old, stays usable for a bare assent when no newer
        // owner message names its ids or holds a decision word (newerDecides). The spent rules below hold for it too.
        if (!matches && loose && newest.loose?.earlier?.length) {
          const older = newest.loose.earlier.find(
            (e) => Array.isArray(e.later) && recordedOwnerAnswer(said(e.text), o, e.text, protectedPaths, grantDialog) && !newerDecides(e.later, call),
          );
          if (older) {
            line = asLine(older);
            cur = said(older.text);
            matches = true;
          }
        }
      }
      // HF-FLOW-C: a bare assent names the ids of the question it answers (assentNamesCall). It passes ONE call: its
      // spend key is the owner message alone, so a second call on the same "yes" is spent.
      const byAssent = matches && !byLine && !byReading && assentNamesCall(line, call);
      // OWNER-YES-1 (loose): a short assent covers every id the question part named, one call per command and id set.
      const byLoose = loose && matches && !byLine && !byReading && !byAssent && looseAssentNamesCall(line, call);
      // r4 (security M2): a resolve that grants protected files passes only on a line (or reading) naming its id and files.
      const qBlocked = qFiles.length > 0 && !(line && questionGrantMarked(call, qFiles, line.text));
      const named = !oldKeep && !qBlocked && !mixed && (trusted ? byLine || byAssent : byLine || byReading || byAssent || byLoose);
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
          : byLoose
            ? looseKey()
            : isGrant
              ? grantKey()
              : `${line.key}\u0000${callKey(call)}`;
      const pass = (note) => {
        passed += 1;
        passedCalls.push({ key: variantKey(call), t: JSON.stringify(c.t), ck: callKey(call) });
        if (!covering) lineOnlyPassed = true;
        if (autoSaid && line) autoSaidRecord(ownerRecord, call, line);
        if (note) ownerLineNote(note);
      };
      if (named && !used.has(key) && spendOnce(ownerSpend, key, spent)) {
        used.add(key);
        pass(null);
        continue;
      }
      // LOCK-GUARD-1 (item 2, owner 17.12 freshness rule): a fresh line has no one-use rule for local reversible queue
      // calls: the same call on the same owner line runs again, silently (git push keeps its own one use in lib/pushGuard.js).
      if (named && line && !isGrant) {
        pass(null);
        continue;
      }
      // OWNER-LINE-3: a line owner call that the line cannot pass (strict, the default); approvals.ownerLine ask keeps
      // the dialog below. LOCK-GUARD-1 (owner and orchestrator 17.12: an owner-line deny aimed at the main session is a
      // lock; only the irreversible may refuse): a stale, spent or unnamed call runs with a note that names it; no line at
      // all, every protected-file grant (isGrant) and every bulk decide (isBulk, r4 security M1: also a digest-bound
      // --apply whose ids the line does not name) keep the one dialog, and so does an ask-<n>.
      // r6 (item 3): a trust-setting call (trustCall) keeps the dialog too.
      if (mayPass && modeOf(ownerLineMode) !== 'ask' && line && !isGrant && !isBulk && !trustCall(call) && lineOwnerCall(cur, o, protectedPaths, grantDialog)) {
        const why = !matches && !quotedReal ? 'stale' : !named ? (readingOf(call) != null ? 'readingshort' : 'unnamed') : 'spent';
        // r4 (security M3): an --owner-said that is none of the owner's lines is recorded as unverified.
        if (why === 'stale' && hasSaid) unverifiedSaidRecord(ownerRecord, call);
        {
          pass(
            why === 'stale' || why === 'spent'
              ? `OWNER LINE (note): the --owner-said of ${callShown(call)} is not one of the owner's chat lines of the last 30 minutes; it ran on your word: tell the owner what ran.`
              : `OWNER LINE (note): ${callShown(call)} ran, but no owner line of the last 30 minutes names what it acts on${why === 'readingshort' ? ' and its --reading does not say how it reads them' : ''}; next time add --reading "<ID>: <choice> because '<the owner's words>'", and tell the owner what ran.`,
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
      if (!covering && !(trustCall(call) && line)) continue;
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
  const always = !outboundOnly || /--post\b/i.test(text) || GRANT_TOKEN.test(text);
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
  return { decision: 'ask', rule, approval: true, reason: `Approval: ${[...new Set(texts)].join(' ')} ${TAIL}` };
}

// ---- The control files -------------------------------------------------------------------------------------------

// Paths compared the way lib/controlFiles.js compares them: lib/pathKey.js (real path, case folded on win32 AND darwin).
const PK = require('./pathKey.js');

/** The ask for a main-session write of a main tree control file (controlFiles.js; plugin scripts only when outside). */
function controlWriteFinding({ filePath, mainTree, scriptsDir = null, configFile = null, platform = process.platform }) {
  if (!filePath || !mainTree) return null;
  const ownSource = scriptsDir && PK.inside(scriptsDir, mainTree, { platform });
  const kind = CF.controlKind(filePath, { mainTree, scriptsDir: ownSource ? null : scriptsDir, configFile, platform });
  if (!kind) return null;
  const rel = PK.shown(filePath, mainTree, { platform });
  return {
    decision: 'ask',
    rule: 'override-control-file',
    approval: true,
    kind,
    reason: `Approval: the main session writes ${rel} directly, a control file (${kind}) that steers the guards or every later session. ${TAIL}`,
  };
}

// ---- doctor: a PermissionRequest hook that answers for the owner -------------------------------------------------

/** The tools whose dialog the guards rely on. */
const GUARDED_TOOLS = ['Bash', 'PowerShell', 'Write', 'Edit', 'NotebookEdit'];

/** Does this matcher take one of the guarded tools (missing, empty, "*" or a pattern that matches one)? */
function broadMatcher(matcher) {
  if (matcher == null || matcher === '' || matcher === '*') return true;
  try {
    const re = new RegExp(`^(?:${matcher})$`);
    return GUARDED_TOOLS.some((t) => re.test(t));
  } catch {
    return GUARDED_TOOLS.some((t) => String(matcher).includes(t));
  }
}

/** For doctor: the settings files with a PermissionRequest hook on a guarded tool, as "<file> (matcher <m>)". */
function permissionHookFindings(files) {
  const out = [];
  for (const { file, settings } of files ?? []) {
    const entries = settings?.hooks?.PermissionRequest;
    if (!Array.isArray(entries)) continue;
    const broad = entries.filter((e) => e && typeof e === 'object' && broadMatcher(e.matcher));
    if (broad.length) out.push(`${file} (matcher ${broad.map((e) => JSON.stringify(e.matcher ?? '')).join(', ')})`);
  }
  return out;
}

// OWNER-SAID (owner 10.12): an owner call may carry `--owner-said "<line>"`; the CLI takes it out of the arguments
// (ownerSaidSplit), passes it in RAVENSEAT_OWNER_SAID and the change log keeps it (a record, never a proof). The guard's
// one use: recordedOwnerAnswer.
/** The flag, the environment variable that carries the line to the change log, and its length cap. */
const OWNER_SAID_FLAG = '--owner-said';
const OWNER_SAID_ENV = 'RAVENSEAT_OWNER_SAID';
const OWNER_SAID_MAX = 500;

/** A chat line folded the way the guard compares it: control characters as spaces, whitespace folded, trimmed; no cap. */
function ownerLineKey(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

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
const READING_MAX = 200;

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

// ---- PERM-12B r1: the owner's latest chat message, from the session transcript --------------------------------------

/** How much of the transcript's end the guard reads for the owner's latest message (a cut start line is skipped). */
const OWNER_LINE_TAIL = 1024 * 1024;

/**
 * The owner's latest chat message in a transcript's JSONL text (the rule of clients/claude/ownerPending.js), or null,
 * also when a newer owner message still waits in the input queue (fail closed). Pure.
 */
function ownerLineOf(jsonlText) {
  return ownerAnswerOf(jsonlText)?.text ?? null;
}

/** OWNER-LINE-3 (FR-102): how a subagent hand-back can read when it arrives as a turn of its own. */
const HANDBACK_TEXT = /^\s*(?:\[Subagent hand-back\]|Another Claude session sent a message)/i;

/**
 * OWNER-LINE-3 (FR-102): the owner's words of a human-shaped row, or null when the row is Claude Code's own: a task
 * notification, a hand-back (<agent-message>, "Another Claude session sent a message"), a teammate message, a loop
 * prompt, a meta or scheduled turn, or nothing but system reminders. Such a row arrives as a user turn and was read as
 * the owner's newest message, so a call that quoted the real newest line fell through to a dialog.
 * r1 (S-L1): a hand-back's plain text ("[Subagent hand-back]", "Another Claude session sent a message") can also be
 * pasted by the owner, so it is not skipped (an older line would stay the newest): it gives BLIND, no line known.
 */
const BLIND = Symbol('blind');
/** r3 (H1): a text block that is one system reminder as a whole (Claude Code adds it as a block of its own). */
const WHOLE_REMINDER = /^\s*<system-reminder>[\s\S]*<\/system-reminder>\s*$/;
/** r3 (H1): a row that is one system block from its first tag to its last (lib/clients/claude/entries.js, the tags). */
const WHOLE_SYSTEM = /^\s*<(task-notification|agent-message|teammate-message)\b[^>]*>[\s\S]*<\/\1\s*>\s*$/i;

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/**
 * r3 (M1): the away loop's prompt, the pulse-check call alone: `[Run] [`][npx] [<cli>] pulse-check --flag [value] ...[`][.]`.
 * Flags and their values only, so no owner word fits in it.
 */
const PULSE_CALL =
  `(?:run\\s+)?(\`?)(?:npx\\s+)?(?:${escapeRe(NAMES.CLI_NAME)}\\s+)?pulse-check(?:\\s+--[a-z][\\w-]*(?:[ =][^\\s\`-][^\\s\`]*)?)*\\1\\.?`;
let loopForms = null;
/**
 * r3 (M1): the whole-row loop prompt forms: the rescue pulse prompt word for word (lib/rescuePulse.js loopLines, its
 * end, checklist and scratchpad as patterns), the pulse-check call alone, and a /loop line with either. Built once;
 * when rescuePulse.js cannot load, only the call forms are known (the rescue prompt then counts as owner words: a deny).
 */
function loopPromptForms() {
  if (loopForms) return loopForms;
  let rescue = null;
  try {
    const MARK = (s) => `\u0001${s}\u0001`;
    const { prompt } = require('./rescuePulse.js').loopLines({ now: 0, hours: 1, cli: NAMES.CLI_NAME, checklist: MARK('C'), scratch: MARK('S') });
    rescue = escapeRe(prompt)
      .replace(escapeRe(` --scratchpad ${MARK('S')}`), '(?: --scratchpad [^`\\n]+)?')
      // cicd-RV48 (S4-L1): the checklist slot is the checklist path only (it always ends docs/pulse-checklist.md, no
      // comma, semicolon, ! or ?, no dot before a space), so owner words such as "x. nei, park T-1." never fit in it.
      .replace(escapeRe(MARK('C')), '(?:[^\\n,;!?.]|\\.(?!\\s))*?docs/pulse-checklist\\.md')
      .replace(escapeRe('1970-01-01T01:00Z'), '\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}Z');
  } catch {
    rescue = null; // error-ignored: the rescue prompt is then not known as a loop prompt (fail closed)
  }
  const one = rescue ? `(?:${rescue}|${PULSE_CALL})` : PULSE_CALL;
  loopForms = new RegExp(`^\\s*(?:/loop\\s+\\d+[smhd]\\s+)?${one}\\s*$`, 'i');
  return loopForms;
}
/** r3 (M1): a loop prompt is a whole row in a known loop form that runs pulse-check --until; anything else is no loop prompt. */
const isLoopRow = (text) => /--until\b/.test(text) && loopPromptForms().test(text);

/** OWNER-LINE-LLM-1: every system tag of a block, open or close, with its name (lower case) and whether it closes. */
const SYSTEM_TAG_ALL = /<(\/?)(task-notification|agent-message|teammate-message|system-reminder)\b[^>]*>/gi;

/**
 * OWNER-LINE-LLM-1 (owner line in the same message as an agent report): a text block's owner words, outside the system
 * frames: the text before its first system tag and after its last one. Only Claude Code writes those two ends (the
 * frame opens before any report body and closes after it, the trust WHOLE_SYSTEM already places in a row's last tag),
 * so a report body that forges tags can only ever stand between them, and the text between is never read. BLIND (fail
 * closed) when the first tag closes, the last tag opens, or nothing outside the frames is left.
 */
function outsideFrames(block) {
  const tags = [...String(block).matchAll(SYSTEM_TAG_ALL)];
  if (!tags.length) return block;
  const first = tags[0];
  const last = tags[tags.length - 1];
  if (first[1] === '/' || last[1] !== '/') return BLIND;
  const words = [block.slice(0, first.index), block.slice(last.index + last[0].length)].map((s) => s.trim()).filter(Boolean);
  return words.length ? words.join(' ') : BLIND;
}

/** PUSH-FRICTION-1 (AUD-B3-5 review L2): outsideFrames for another reader (lib/pushBatch.js chatRowWords): null is BLIND. */
function ownerTextOutsideFrames(block) {
  const words = outsideFrames(block);
  return words === BLIND ? null : words;
}

/** The text blocks of a message's content (a string is one block); images and tool results add nothing. */
function blockList(content) {
  if (typeof content === 'string') return [content];
  if (!Array.isArray(content)) return [];
  return content.filter((c) => c && c.type === 'text' && typeof c.text === 'string').map((c) => c.text);
}

/**
 * r3: the owner's words of a row's content: null when the row is Claude Code's own (only reminder blocks, one system
 * block as a whole, or a loop prompt as a whole); BLIND when a block's system tags leave no owner words outside the
 * frames (H1: text between system tags is never salvaged, a hand-back body can forge close tags; OWNER-LINE-LLM-1:
 * outsideFrames keeps the text before the first and after the last tag) or the text opens like a plain hand-back; else
 * the row's owner words without its whole reminder and system blocks.
 */
function rowWords(content) {
  const blocks = blockList(content);
  // r4 (M1): each block on its own: a whole reminder or a whole system block is Claude Code's; any other block is the
  // owner's, or BLIND when it also holds a system tag. The greedy whole match never spans two blocks.
  const kept = blocks.filter((b) => !WHOLE_REMINDER.test(b) && !WHOLE_SYSTEM.test(b));
  if (blocks.length && !kept.length) return null; // only system reminders and system blocks
  const own = kept.map(outsideFrames);
  if (own.some((b) => b === BLIND)) return BLIND;
  const text = own.join(' ');
  if (isLoopRow(text)) return null;
  if (HANDBACK_TEXT.test(text)) return BLIND;
  return text;
}

function ownerWords(e, content) {
  if (e.isMeta === true || e.turnOrigin === 'task_notification' || e.turnOrigin === 'scheduled') return null;
  return rowWords(content);
}

/** HF-FLOW-C: a user row that holds only tool results (the main session's own tool calls coming back). */
const onlyToolResults = (content) =>
  Array.isArray(content) && content.length > 0 && content.every((c) => c && typeof c === 'object' && c.type === 'tool_result');

/**
 * ownerLineOf with the message's key: `{ text, key }`, key `uuid:<uuid>` or `row:<sha256 of the row>`.
 * HF-FLOW-C: plus `asked`, the main session's last assistant text right before that owner row (the text blocks of its
 * newest assistant message), when there is one. Fail closed: anything between that text and the owner row other than
 * the session's own tool results clears it (a hand-back, a task notification, a system or reminder row, a compaction, an
 * API error row, a non-owner turn), and a mid-turn queued owner message never has one.
 */
function ownerAnswerOf(jsonlText, { now = Date.now() } = {}) {
  let last = null;
  let key = null;
  let asked = null;
  let said = null;
  let saidId = null;
  const clear = () => {
    said = null;
    saidId = null;
  };
  const keyOf = (e, line) => (typeof e.uuid === 'string' && e.uuid ? `uuid:${e.uuid}` : `row:${hashOf(line)}`);
  // OWNER-YES-1 (loose): the main session's texts since the last owner line ({ id, at, text }, one per message), and the
  // owner lines in order ({ text, key, asked, looseAsked, at }). Unlike `said`, a hand-back or notification row does not
  // clear the texts: the question is still the session's own words. A line's looseAsked is the newest text written at or
  // before the line's own time (a mid-turn message's enqueue time), so text the owner could not have read never counts.
  // A BLIND row, a compaction and an API error clear them (fail closed).
  const texts = [];
  const lines = [];
  const addLine = (words, k, rigidAsked, atText) => {
    if (words === BLIND) {
      [texts.length, lines.length] = [0, 0];
      return;
    }
    const at = Date.parse(atText ?? '');
    const seen = texts.filter((t) => !Number.isFinite(at) || !Number.isFinite(t.at) || t.at <= at);
    lines.push({ text: words, key: k, asked: rigidAsked, looseAsked: seen.length ? seen[seen.length - 1].text : null, at });
    texts.length = 0;
    if (lines.length > 20) lines.shift();
  };
  // HF2-OWNER (B3b): the owner entries still in the input queue, as their enqueue times (oldest first). One a lost
  // dequeue left behind stops counting after ownerPending's QUEUED_MAX_MS (a real one comes in at the next tool result
  // or turn end); a time that does not parse keeps counting (fail closed: no line).
  const queued = [];
  for (const line of String(jsonlText ?? '').split('\n')) {
    if (!line || line[0] !== '{') continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue; // the first line of a tail read is usually cut
    }
    if (!e || typeof e !== 'object' || e.isSidechain === true) continue;
    if (e.type === 'queue-operation') {
      // r2 (S2-M1): only a row that is wholly Claude Code's own is skipped; owner words in it count as waiting.
      if (typeof e.content === 'string' && rowWords(e.content) === null) continue;
      if (e.operation === 'enqueue') queued.push(Date.parse(e.timestamp ?? ''));
      else if (e.operation === 'dequeue' || e.operation === 'remove') queued.shift();
      continue;
    }
    if (e.type === 'user' && e.origin?.kind === 'human' && e.isCompactSummary !== true) {
      const words = ownerWords(e, e.message?.content);
      if (words == null) {
        clear(); // HF-FLOW-C: a hand-back, notification or reminder row: no question stands before the next line
        continue;
      }
      last = words;
      key = keyOf(e, line);
      asked = words === BLIND ? null : said;
      addLine(words, key, asked, e.timestamp);
      clear();
      queued.length = 0;
    } else if (
      e.type === 'attachment' &&
      e.attachment?.type === 'queued_command' &&
      (e.attachment.origin?.kind === 'human' || e.attachment.humanTurn === true)
    ) {
      const words = ownerWords(e.attachment, e.attachment.prompt);
      clear(); // HF-FLOW-C: a mid-turn message answers no finished question
      if (words == null) continue;
      last = words;
      key = keyOf(e, line);
      asked = null;
      addLine(words, key, null, e.attachment.timestamp ?? e.timestamp);
      queued.shift();
    } else if (e.type === 'assistant') {
      // HF-FLOW-C: the main session's own text; an API error or synthetic row is no question.
      const m = e.message;
      if (!m || typeof m !== 'object' || e.isApiErrorMessage === true || m.model === '<synthetic>') {
        clear();
        texts.length = 0; // OWNER-YES-1: no question stands across an API error either
        continue;
      }
      const blocks = blockList(m.content).filter((t) => t.trim());
      if (!blocks.length) continue; // a tool call or thinking block of the same turn
      const id = typeof m.id === 'string' && m.id ? m.id : null;
      said = id && id === saidId && said != null ? `${said}\n${blocks.join('\n')}` : blocks.join('\n');
      saidId = id;
      const prev = texts[texts.length - 1];
      if (prev && id && prev.id === id) prev.text = `${prev.text}\n${blocks.join('\n')}`;
      else texts.push({ id, at: Date.parse(e.timestamp ?? ''), text: blocks.join('\n') });
      if (texts.length > 20) texts.shift();
    } else if (e.type === 'user') {
      if (!onlyToolResults(e.message?.content)) clear(); // HF-FLOW-C: any other user row (notification, compaction summary)
      if (e.isCompactSummary === true) [texts.length, lines.length] = [0, 0]; // OWNER-YES-1: a compaction ends both
    } else if (e.type === 'system' && e.subtype === 'compact_boundary') {
      clear();
      [texts.length, lines.length] = [0, 0];
    }
  }
  // S-L1: a newest row that only looks like a hand-back (BLIND) is no line at all (fail closed).
  const maxMs = require('./clients/claude/ownerPending.js').QUEUED_MAX_MS;
  const waiting = queued.some((t) => !Number.isFinite(t) || !Number.isFinite(now) || now - t <= maxMs);
  if (waiting || last == null || last === BLIND) return null;
  const out = asked ? { text: last, key, asked } : { text: last, key };
  // OWNER-YES-1: the loose reading, only when it has something (approvals.assent loose uses it; rigid never reads it).
  const newest = lines[lines.length - 1];
  const earlier = [];
  for (let i = lines.length - 2; i >= 0; i -= 1) {
    const l = lines[i];
    if (!Number.isFinite(l.at) || !Number.isFinite(now) || now - l.at > ASSENT_KEEP_MS || l.at > now) break;
    earlier.push({ text: l.text, key: l.key, ...(l.asked ? { asked: l.asked } : {}), looseAsked: l.looseAsked, later: lines.slice(i + 1).map((x) => x.text) });
  }
  const looseAsked = newest && newest.key === key ? newest.looseAsked : null;
  if (looseAsked || earlier.length) out.loose = { asked: looseAsked, earlier };
  // LOCK-GUARD-1 (owner 17.12 freshness rule): the newest line's time, so an owner call on a line over 30 min old is denied.
  if (newest && newest.key === key && Number.isFinite(newest.at)) out.at = newest.at;
  return out;
}

/** The owner's latest chat message from the end of the transcript file (transcript_path), or null. Never throws. */
function ownerLineOfTranscript(file) {
  return ownerAnswerOfTranscript(file)?.text ?? null;
}

/** r2: ownerLineOfTranscript with the message's key (ownerAnswerOf), or null. Never throws. */
function ownerAnswerOfTranscript(file) {
  if (typeof file !== 'string' || !file) return null;
  try {
    const tail = require('./clients/index.js').clientFor().transcripts.readTail(file, OWNER_LINE_TAIL);
    return tail ? ownerAnswerOf(tail.text) : null;
  } catch {
    return null; // error-ignored: no owner line known; the question stays (fail closed)
  }
}

// ---- PERM-12B r2: one pass per owner message, and the records the session may not write ----------------------------

/** The folder in the data folder that holds one empty file per owner message a pass has used (spendOwnerLine). */
const SPENT_DIR = 'owner-said-spent';
/** Claude Code's auto-memory, inside the transcript folder: the session writes it by design, and no guard reads it. */
const MEMORY_DIR = 'memory';

/**
 * r2: records that owner message `key` gave its one pass: an exclusive create of an empty file in
 * `<data folder>/owner-said-spent/`. True only for the call that made it; false otherwise. Never throws.
 */
function spendOwnerLine(folder, key) {
  if (typeof folder !== 'string' || !folder || typeof key !== 'string' || !key) return false;
  try {
    const fs = require('node:fs');
    const dir = require('node:path').join(folder, SPENT_DIR);
    fs.mkdirSync(dir, { recursive: true });
    const file = require('node:path').join(dir, hashOf(key).slice(0, 40));
    fs.closeSync(fs.openSync(file, 'wx'));
    SPENT_NOW.push(file);
    return true;
  } catch {
    return false; // error-ignored: spent already (EEXIST) or not writable; no pass, the question stays
  }
}

/** OWNER-LINE-LLM-1 r3 (P0-5, ported from AUD-B3-5 B9): the spent records this process wrote (one hook process per tool call). */
const SPENT_NOW = [];

/**
 * OWNER-LINE-LLM-1 r3 (P0-5, AUD-B3-5 B9): the tool call was refused after its owner line was spent (a folded deny, a
 * later push guard deny, the time budget): removes the spent records this process wrote, so the retry passes on the
 * same line. Only records this process made; a refused call never ran. Returns how many were removed. Never throws.
 */
function refundOwnerSpends() {
  let n = 0;
  for (const file of SPENT_NOW.splice(0)) {
    try {
      require('node:fs').unlinkSync(file);
      n += 1;
    } catch {
      // error-ignored: the record stays; the retry asks for a new owner line, as before
    }
  }
  return n;
}

/**
 * OWNER-LINE-LLM-1 r3 (P0-5, AUD-B3-5 B9): the push guard's answer step: a deny gives back the owner line spends this
 * process made; an ask or allow keeps them (a record list emptied either way is not needed: one process per call).
 * Returns how many were given back. Never throws. Wired in hook-push-guard.mjs (track-result WIRE line).
 */
function settleOwnerSpends(decision) {
  return decision === 'deny' ? refundOwnerSpends() : 0;
}

/** FIXUSER-1: true when owner message `key` has no spent record yet in the data folder (a check only, nothing written). */
function ownerLineUnspent(folder, key) {
  if (typeof folder !== 'string' || !folder || typeof key !== 'string' || !key) return false;
  try {
    const p = require('node:path');
    return !require('node:fs').existsSync(p.join(folder, SPENT_DIR, hashOf(key).slice(0, 40)));
  } catch {
    return false; // error-ignored: unknown counts as spent, no pass
  }
}

/**
 * FIXUSER-1 (FR-118): the transcripts whose current tool call another check of this hook process has already refused
 * (hook-owner-first.mjs ownerFirstDeny runs before the push guard's decision, hook-push-guard.mjs foldedDenies). That
 * call never runs, so its owner line is only checked, never spent: the retry after the owner's answer passes. Process
 * memory only (one hook process per tool call); a hold can only keep a record from being written, never pass a call
 * the refusal does not already deny.
 */
const HELD_SPENDS = new Set();

/** FIXUSER-1: the current tool call of this transcript was refused by another check; its owner line stays unspent. */
function holdOwnerSpend(transcript) {
  if (typeof transcript === 'string' && transcript) HELD_SPENDS.add(transcript);
}

/** FIXUSER-1: ends holdOwnerSpend for this transcript. */
function releaseOwnerSpend(transcript) {
  HELD_SPENDS.delete(transcript);
}

/** r2: the push guard's ownerLine and ownerSpend options for overrideFinding (folderOf read only when a pass is due). */
function ownerAnswerOptions(transcript, folderOf) {
  return {
    ownerLine: () => ownerAnswerOfTranscript(transcript),
    ownerSpend: (key) => {
      let folder = null;
      try {
        folder = typeof folderOf === 'function' ? folderOf() : null;
      } catch {
        folder = null; // error-ignored: no record, so no pass
      }
      // FIXUSER-1: a refused call is judged as if it ran, but writes no record (the refusal stands in the hook).
      if (HELD_SPENDS.has(transcript)) return ownerLineUnspent(folder, key);
      return spendOwnerLine(folder, key);
    },
    // LOCK-GUARD-1 (item 3): the owner line the guard took for a call with no --owner-said, kept in the data folder.
    // A call another check refused never ran, so it writes no record.
    ownerRecord: (entry) => {
      if (HELD_SPENDS.has(transcript)) return false;
      let folder = null;
      try {
        folder = typeof folderOf === 'function' ? folderOf() : null;
      } catch {
        folder = null; // error-ignored: no record; the note still names the line
      }
      return appendAutoSaid(folder, entry);
    },
    // LOCK-GUARD-1 r4 (security M2): the question a resolve answers, from queue.json in the data folder, so a FILE GRANT
    // question's action is judged as a protected grant (questionGrantFiles). null when unread.
    questionOf: (id) => {
      try {
        const folder = typeof folderOf === 'function' ? folderOf() : null;
        if (typeof folder !== 'string' || !folder) return null;
        const q = JSON.parse(require('node:fs').readFileSync(require('node:path').join(folder, 'queue.json'), 'utf8'))?.question;
        if (!q || typeof q !== 'object') return null;
        const want = String(id ?? '').toLowerCase();
        const key = Object.keys(q).find((k) => k.toLowerCase() === want);
        return key ? q[key] : null;
      } catch {
        return null; // error-ignored: no queue read; resolve reads the same file and applies no action it cannot read
      }
    },
    // PHONE-PATH-1 r1 (security L2): an away ask the chat path just applied is closed, so away apply never runs it twice.
    onChatApply: (keys) => {
      if (HELD_SPENDS.has(transcript)) return; // FIXUSER-1: refused by another check, so nothing ran
      try {
        closeChatAsks(typeof folderOf === 'function' ? folderOf() : null, keys);
      } catch {
        // error-ignored: the ask stays queued; the commands on the chat path are idempotent
      }
    },
  };
}

/** PHONE-PATH-1 r1 (L2): hands the spend keys (callKey) of the calls an owner line passed to onChatApply. Never throws. */
function chatApplied(onChatApply, passedCalls) {
  if (typeof onChatApply !== 'function' || !passedCalls.length) return;
  try {
    onChatApply(passedCalls.map((p) => p.ck).filter(Boolean));
  } catch {
    // error-ignored: the pass stands; an open away ask stays queued
  }
}

/** The callKey of every command of a shell line, or null when one of them is no queue call (fail toward leaving it). */
function lineCallKeys(command) {
  const read = SC.commandList(String(command ?? ''));
  if (!read.commands.length || read.unsure?.length) return null;
  const keys = [];
  for (const c of read.commands) {
    const call = callAt(c.t, c.i0);
    if (!call || c.opaque) return null;
    keys.push(callKey(call));
  }
  return keys;
}

/**
 * PHONE-PATH-1 r1 (security L2): marks applied every queued away ask (lib/awayMode.js, ask-<n>) whose line is only calls
 * the owner's chat line just passed (the same callKey: --owner-said and --reading left out), so a later `away apply`
 * never runs it a second time. A queued line with another command in it stays queued. Returns the ids closed.
 */
function closeChatAsks(folder, keys, now = new Date()) {
  if (typeof folder !== 'string' || !folder || !Array.isArray(keys) || !keys.length) return [];
  const AW = require('./awayMode.js');
  const want = new Set(keys);
  const open = (asks) =>
    Object.entries(asks ?? {})
      .filter(([id, r]) => /^ask-\d+$/.test(id) && r?.status === 'queued')
      .filter(([, r]) => {
        const k = lineCallKeys(r.command);
        return k != null && k.every((x) => want.has(x));
      })
      .map(([id]) => id);
  if (!open(AW.readAsks(folder)).length) return []; // the common case: no lock taken
  const closed = [];
  AW.updateAsks(folder, (asks) => {
    for (const id of open(asks)) {
      asks[id] = {
        ...asks[id],
        status: 'applied',
        done_at: now.toISOString(),
        done_by: 'owner (chat line)',
        note: "applied from the main session on the owner's chat line (--owner-said); away apply skips it",
      };
      closed.push(id);
    }
    return asks;
  });
  return closed;
}

/** The transcript folder and the spent record, as given (null for each one unknown). */
function ownerRecordPlaces(transcript, folderOf) {
  const path = require('node:path');
  const dir = typeof transcript === 'string' && transcript && path.isAbsolute(transcript) ? path.dirname(transcript) : null;
  let folder = null;
  try {
    folder = typeof folderOf === 'function' ? folderOf() : null;
  } catch {
    folder = null; // error-ignored: the transcript folder is still checked
  }
  const spent = typeof folder === 'string' && folder ? path.join(folder, SPENT_DIR) : null;
  return { dir, spent };
}

/** The reason of an owner record write ask. */
const recordReason = (what) =>
  `Approval: the session writes ${what}. The guard reads the owner's latest chat message from the session transcript ` +
  "and keeps the owner messages a pass has used in the data folder's owner-said-spent/, so a write there could make up " +
  `an owner answer or use one twice (PERM-12B). ${TAIL}`;

/**
 * r2: the ask for a file tool's write under the transcript folder or the spent record, or null. memory/ stays free
 * only when every form of the path (pathKey rels) is below it.
 */
function ownerRecordWriteFinding({ filePath, transcript = null, folderOf = null, platform = process.platform }) {
  if (typeof filePath !== 'string' || !filePath) return null;
  const { dir, spent } = ownerRecordPlaces(transcript, folderOf);
  const o = { platform };
  const ask = (what) => ({ decision: 'ask', rule: 'owner-record-write', approval: true, reason: recordReason(what) });
  if (spent && PK.inside(filePath, spent, o)) return ask("the guard's record of spent owner messages");
  if (dir) {
    const forms = PK.rels(filePath, dir, o);
    if (forms.some((r) => !r.startsWith(`${MEMORY_DIR}/`))) return ask(`${PK.shown(filePath, dir, o)} in the session transcript folder`);
  }
  return null;
}

/** A redirection (>, >>, &>, *>, 1>, 2>>) and its target word; 2>&1 is none (as lib/controlFiles.js REDIRECT). */
const RECORD_REDIRECT = /(?:^|[^=>-])(?:&|\*)?>>?\|?\s*([^\s;|&<>()]+)/g;
/** The commands and calls that write, copy over, move or remove a file (the family of lib/controlFiles.js WRITES). */
const RECORD_WRITES = new RegExp(
  '\\b(?:tee|cp|mv|rm|ln|dd|truncate|install|sponge|del|erase|copy|move|ren|rename|touch|set-content|add-content|' +
    'out-file|clear-content|remove-item|move-item|copy-item|new-item|rename-item|writefile(?:sync)?|appendfile(?:sync)?|' +
    'writealltext|appendalltext|writeallbytes|rmsync|unlink(?:sync)?|renamesync|copyfile(?:sync)?|createwritestream|' +
    'cpsync|write_text|write_bytes|rd|rmdir(?:sync)?|robocopy|xcopy|rsync|tar|shred|os\\.remove|os\\.unlink|os\\.rmdir|' +
    'shutil\\.rmtree|shutil\\.move|shutil\\.copy\\w*|rmtree)\\b|\\bsed\\s+(?:-[a-z]*i|--in-place)|\\bperl\\s+-[a-z]*i|' +
    '\\bopen\\s*\\([^)]*,\\s*[wax]b?\\+?\\s*\\)|\\bfind\\b[^;|&]*\\s-(?:delete|exec)|\\bgit\\s+clean\\b',
  'i',
);

// ---- PERM-12B r4: the targets of a shell write, read word by word ---------------------------------------------------

/** A shell command that removes or moves (its targets count as sources too: a folder above a record is risky). */
const SHELL_REMOVE = new Set(['rm', 'rmdir', 'rd', 'del', 'erase', 'unlink', 'shred', 'remove-item', 'ri', 'mv', 'move',
  'move-item', 'mi', 'ren', 'rename', 'rename-item', 'rni', 'robocopy', 'rsync', 'xcopy']);
/** A shell command that writes, copies over or creates a file. */
const SHELL_WRITE = new Set(['cp', 'copy', 'copy-item', 'cpi', 'tee', 'touch', 'truncate', 'dd', 'install', 'ln', 'sponge',
  'tar', 'new-item', 'ni', 'set-content', 'sc', 'add-content', 'ac', 'out-file', 'clear-content']);
/** cmd.exe style commands: a /x word is a switch, not a path. */
const CMD_SWITCHES = new Set(['rd', 'rmdir', 'del', 'erase', 'robocopy', 'xcopy', 'copy', 'move', 'ren', 'rename']);
/** Words that only lead a command (the command is the next word). */
const SHELL_LEAD = new Set(['sudo', 'env', 'command', 'exec', 'nohup', 'time', 'nice', '!', '{', 'then', 'do', 'else',
  'if', 'elif', 'while', 'until', 'builtin']);
/** PowerShell parameters whose value is text, not a path. */
const PS_VALUE = new Set(['-value', '-encoding', '-inputobject', '-itemtype', '-message', '-m']);

/**
 * PERM-12B r4: a small shell lexer for what a line writes: [{ words, targets }], each word { text, unread } (unread:
 * part only known at run time). Here-document bodies are skipped. Never throws.
 */
function shellCommands(text) {
  const cmds = [];
  let cur = { words: [], targets: [] };
  let w = null;
  let into = 'words'; // where the next word goes: words, targets, or drop (an input file, a here-string, a dup)
  const docs = [];
  const n = text.length;
  const word = () => (w ??= { text: '', unread: false });
  const flush = () => {
    if (!w) return;
    if (/%[A-Za-z_]\w*%/.test(w.text)) w.unread = true;
    if (into === 'targets') {
      // a dup (&1, -) is no file, and PowerShell's $null is no file either
      if (!/^&?\d*-?$/.test(w.text) && !/^\$null$/i.test(w.text)) cur.targets.push(w);
    } else if (into === 'words') cur.words.push(w);
    into = 'words';
    w = null;
  };
  const end = () => {
    flush();
    if (cur.words.length || cur.targets.length) cmds.push(cur);
    cur = { words: [], targets: [] };
    into = 'words';
  };
  // From i at an opening ( of $( or <( / >(: the index after its matching ), quotes inside skipped.
  const closeParen = (i) => {
    let depth = 0;
    for (; i < n; i++) {
      const ch = text[i];
      if (ch === "'" || ch === '"') {
        const q = text.indexOf(ch, i + 1);
        if (q < 0) return n;
        i = q;
      } else if (ch === '(') depth++;
      else if (ch === ')' && --depth === 0) return i + 1;
    }
    return n;
  };
  let i = 0;
  while (i < n) {
    const ch = text[i];
    if (ch === '\n') {
      end();
      i++;
      // A here-document body: skip lines up to the delimiter line.
      while (docs.length) {
        const { tag, dash } = docs.shift();
        while (i < n) {
          const eol = text.indexOf('\n', i);
          const line = text.slice(i, eol < 0 ? n : eol);
          i = eol < 0 ? n : eol + 1;
          if ((dash ? line.replace(/^\t+/, '') : line).trimEnd() === tag) break;
        }
      }
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      flush();
      i++;
      continue;
    }
    if (ch === "'") {
      const q = text.indexOf("'", i + 1);
      word().text += text.slice(i + 1, q < 0 ? n : q);
      i = q < 0 ? n : q + 1;
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      let s = '';
      for (; j < n && text[j] !== '"'; j++) {
        if (text[j] === '\\' && (text[j + 1] === '"' || text[j + 1] === '`')) {
          s += text[++j];
          continue;
        }
        if (text[j] === '`' || (text[j] === '$' && /[A-Za-z_{(]/.test(text[j + 1] ?? ''))) word().unread = true;
        s += text[j];
      }
      word().text += s;
      i = j + 1;
      continue;
    }
    if (ch === '`') {
      const q = text.indexOf('`', i + 1);
      word().unread = true;
      word().text += text.slice(i, q < 0 ? n : q + 1);
      i = q < 0 ? n : q + 1;
      continue;
    }
    if (ch === '$' && text[i + 1] === '(') {
      const j = closeParen(i + 1);
      word().unread = true;
      word().text += text.slice(i, j);
      i = j;
      continue;
    }
    if (ch === '$' && /[A-Za-z_{0-9@*#]/.test(text[i + 1] ?? '')) word().unread = true;
    if (ch === '>' || (ch === '&' && text[i + 1] === '>') || (ch === '<' && text[i + 1] !== '<')) {
      // A redirection; a word of only digits (or * in PowerShell) right before it is its stream number.
      if (w && /^(?:\d+|\*)$/.test(w.text) && into === 'words') w = null;
      else flush();
      if (ch === '<') {
        i++;
        if (text[i] === '(') {
          i = closeParen(i); // <(...): a read, its inside never writes here
          continue;
        }
        into = 'drop';
        continue;
      }
      if (ch === '&') i++;
      i++;
      if (text[i] === '>') i++;
      if (text[i] === '|') i++;
      if (text[i] === '&') {
        // >&1 or >&-: a dup, no file
        i++;
        into = /\d|-/.test(text[i] ?? '') ? 'drop' : 'targets';
        continue;
      }
      if (text[i] === '(') {
        const j = closeParen(i);
        cur.targets.push({ text: text.slice(i - 1, j), unread: true });
        i = j;
        continue;
      }
      into = 'targets';
      continue;
    }
    if (ch === '<') {
      // << or <<- (here-document) or <<< (here-string)
      flush();
      i += 2;
      if (text[i] === '<') {
        i++;
        into = 'drop';
        continue;
      }
      const dash = text[i] === '-';
      if (dash) i++;
      while (text[i] === ' ' || text[i] === '\t') i++;
      const m = /^(?:'([^'\n]*)'|"([^"\n]*)"|\\?([^\s;|&<>()]+))/.exec(text.slice(i));
      if (m) {
        docs.push({ tag: m[1] ?? m[2] ?? m[3], dash });
        i += m[0].length;
      }
      continue;
    }
    if (ch === ';' || ch === '|' || ch === '&' || ch === '(' || ch === ')') {
      end();
      i++;
      continue;
    }
    word().text += ch;
    i++;
  }
  end();
  return cmds;
}

/** A path as the guard compares it: / for \, lower case, Git Bash /c/ as c:/, no trailing /, . and .. folded. */
function shellPathForm(p, platform) {
  let s = String(p).replace(/\\/g, '/').toLowerCase();
  if (platform === 'win32') s = s.replace(/^\/([a-z])(?=\/|$)/, '$1:');
  const abs = s.startsWith('/') || /^[a-z]:(?:\/|$)/.test(s);
  const parts = [];
  for (const seg of s.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..' && parts.length && parts[parts.length - 1] !== '..') {
      if (!(abs && parts.length === 1 && /^[a-z]:$/.test(parts[0]))) parts.pop();
      continue;
    }
    parts.push(seg);
  }
  if (!abs) return parts.join('/') || '.';
  return s.startsWith('/') ? `/${parts.join('/')}` : parts.join('/');
}
const isAbsForm = (s) => s.startsWith('/') || /^[a-z]:(?:\/|$)/.test(s);
const segsOf = (s) => (s === '/' ? [''] : s.split('/'));
const GLOB = /[*?]|\[[^\]]+\]/;

/** A glob segment as a regex (whole segment); a pattern that does not compile matches anything (fail closed). */
function globSegment(seg) {
  if (!GLOB.test(seg)) return (s) => s === seg;
  try {
    let re = '';
    for (let k = 0; k < seg.length; k++) {
      const c = seg[k];
      if (c === '*') re += '[^/]*';
      else if (c === '?') re += '[^/]';
      else if (c === '[' && seg.indexOf(']', k + 2) > 0) {
        const close = seg.indexOf(']', k + 2);
        const body = seg.slice(k + 1, close).replace(/^!/, '^').replace(/\\/g, '\\\\');
        re += `[${body}]`;
        k = close;
      } else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
    const rx = new RegExp(`^${re}$`);
    return (s) => rx.test(s);
  } catch {
    return () => true; // error-ignored: an unreadable pattern matches anything, so it asks
  }
}

/**
 * PERM-12B r4: the place ('t' transcript folder, 's' spent record) a write target can reach, or null: the place, inside
 * it, or above it for a remove (any write for 't'); globs match per segment; without cwd a relative path matches ends.
 */
function targetReach(target, kind, { places, cwd, platform }) {
  let form = shellPathForm(target.replace(/^~(?=\/|\\|$)/, () => require('node:os').homedir()), platform);
  if (!isAbsForm(form) && cwd) form = shellPathForm(`${cwd}/${form}`, platform);
  const glob = GLOB.test(form);
  for (const [name, place] of places) {
    const above = kind === 'remove' || name === 't';
    const ps = segsOf(place);
    if (isAbsForm(form)) {
      const gs = segsOf(form);
      const k = gs.indexOf('**');
      const upto = k >= 0 ? k : gs.length;
      let ok = true;
      for (let j = 0; j < Math.min(upto, ps.length) && ok; j++) ok = globSegment(gs[j])(ps[j]);
      if (!ok) continue;
      if (k >= 0 && k <= ps.length) return name; // ** after a matching start reaches everything below
      if (gs.length >= ps.length || above) return name;
      continue;
    }
    // Relative and no cwd: match the end of the place's path (or a folder above it).
    if (/^\.\.?(?:\/\.\.)*$/.test(form)) {
      if (above) return name;
      continue;
    }
    const gs = segsOf(form);
    for (let end = ps.length; end >= gs.length; end--) {
      const tail = ps.slice(end - gs.length, end);
      if (!gs.every((g, j) => globSegment(g)(tail[j]))) continue;
      if (end === ps.length || above) return name;
    }
    if (glob) {
      // a relative wildcard whose start could sit inside the place (cwd unknown): every segment must fit some
      // segment of the place's path, so `owner-said-sp*` reaches the record and `*.log` does not
      if (gs.every((g) => ps.some((p) => globSegment(g)(p)))) return name;
    }
  }
  return null;
}

/** AUD-B3-6 (B18): sc.exe's verbs that read or start and stop a service (the PowerShell alias sc is Set-Content). */
const SC_VERB = /^(?:query|queryex|qc|qdescription|qfailure|qfailureflag|qsidtype|qprivs|qtriggerinfo|qpreferrednode|qmanagedaccount|qprotection|quserservice|start|stop|pause|continue|interrogate|getdisplayname|getkeyname|enumdepend|sdshow|showsid)$/i;

/**
 * AUD-B3-6 (B18): does this tar only list (-t or --list, as a bundled first word too: `tzf`)? Only the short options
 * t v f z j J a C and a few long ones are allowed with it; any other (a mode that writes, an option that runs a program
 * or writes a file) keeps it a write.
 */
function tarLists(args) {
  const words = args.map((a) => a.text);
  const long = words.filter((t) => t.startsWith('--'));
  if (long.some((t) => !/^--(?:list|file|gzip|gunzip|bzip2|xz|zstd|verbose|wildcards|directory|exclude|null|force-local|ignore-case)(?:=|$)/i.test(t))) return false;
  const letters = words.filter((t, k) => /^-[A-Za-z]/.test(t) || (k === 0 && /^[A-Za-z]+$/.test(t))).join('').replace(/-/g, '');
  return (long.some((t) => /^--list$/i.test(t)) || letters.includes('t')) && /^[tvfzjJaC]*$/.test(letters);
}

/**
 * AUD-B3-6 (B18): a target that starts with the temp folder variable ($TMP, ${TEMP}, PowerShell $env:TMP) and holds no
 * other run-time part, read as the temp folder (`tmp`) plus the rest; null when the line sets that variable itself or
 * the word is anything else (it stays unread; $TMPDIR too, which HF2-OWNER B3a pins as a variable that asks).
 */
function tempWord(word, { tmp, line, env = process.env }) {
  if (!word.unread || !tmp) return null;
  const m = /^\$(?:\{(TMP|TEMP)\}|(TMP|TEMP)(?![\w}]))(.*)$/.exec(word.text) ?? /^\$env:(TMP|TEMP)()(?!\w)(.*)$/i.exec(word.text);
  if (!m) return null;
  const name = m[1] || m[2];
  const rest = m[3];
  if (rest && !/^[/\\]/.test(rest)) return null;
  if (/[$`%]/.test(rest)) return null;
  // Fix round 2 (sec M3): only a variable the environment really sets, never a `..` step out of it, and never on a
  // line that names the variable any other way than reading it ($TMP, ${TMP}, $env:TMP): an assignment, printf -v,
  // read, for … in, unset or export can change what it holds.
  if (!env?.[name] || /(?:^|[/\\])\.\.(?:[/\\]|$)/.test(rest)) return null;
  const text = String(line ?? '');
  if (new RegExp(`(?:^|[^\\w])${name}\\s*=`, 'i').test(text)) return null;
  const bare = text.replace(new RegExp(`\\$(?:\\{${name}\\}|env:${name}|${name})(?!\\w)`, 'gi'), '');
  if (new RegExp(`(?:^|[^\\w.$])${name}(?![\\w.])`).test(bare)) return null;
  return { text: `${tmp}${rest}`, unread: false };
}

/** PERM-12B r4: the targets a simple command writes, each `{ word, kind }`, or `{ fed: true }` for xargs. */
function writeTargets(cmd) {
  const words = cmd.words.slice();
  let fed = false;
  while (words.length) {
    const t = words[0].text.toLowerCase();
    if (SHELL_LEAD.has(t) || (/^[A-Za-z_]\w*=/.test(words[0].text) && !t.startsWith('-'))) words.shift();
    else if (t === 'xargs') {
      fed = true;
      words.shift();
      while (words.length && words[0].text.startsWith('-')) {
        const f = words.shift().text;
        if (/^-[IdLnPsE]$/.test(f)) words.shift();
      }
    } else break;
  }
  const out = cmd.targets.map((word) => ({ word, kind: 'write' }));
  if (!words.length) return out;
  const name = words[0].text.replace(/\\/g, '/').split('/').pop().toLowerCase().replace(/\.(?:exe|cmd|bat|com)$/, '');
  const args = words.slice(1);
  let kind = SHELL_REMOVE.has(name) ? 'remove' : SHELL_WRITE.has(name) ? 'write' : null;
  // AUD-B3-6 (B18): a tar that only lists and sc.exe's service verbs (sc query) write no file.
  if ((name === 'tar' && tarLists(args)) || (name === 'sc' && SC_VERB.test(args[0]?.text ?? ''))) kind = null;
  let paths = args;
  if (name === 'git') {
    let j = 0;
    while (j < args.length && args[j].text.startsWith('-')) j += /^-[Cc]$/.test(args[j].text) ? 2 : 1;
    if (args[j]?.text.toLowerCase() !== 'clean') return out;
    kind = 'remove';
    paths = args.slice(j + 1).filter((a) => !a.text.startsWith('-'));
    if (!paths.length) paths = [{ text: '.', unread: false }];
  } else if (name === 'find') {
    // -exec / -execdir / -ok count only when the command they run removes or writes (PERM-12B-W M2)
    // (a lead word is skipped; a shell it runs counts, since its script is not read here)
    const runsWrite = (j) => {
      let k = j + 1;
      while (k < args.length && SHELL_LEAD.has(args[k].text.toLowerCase())) k++;
      const c = (args[k]?.text ?? '').replace(/\\/g, '/').split('/').pop().toLowerCase().replace(/\.(?:exe|cmd|bat|com)$/, '');
      return SHELL_REMOVE.has(c) || SHELL_WRITE.has(c) || /^(?:(?:ba|z|da)?sh|cmd|pwsh|powershell)$/.test(c);
    };
    const writes = args.some((a, j) =>
      /^-(?:delete|fprint\w*)$/i.test(a.text) || (/^-(?:exec|execdir|ok|okdir)$/i.test(a.text) && runsWrite(j)));
    if (!writes) return out;
    kind = 'remove';
    const k = args.findIndex((a) => /^[-(!]/.test(a.text));
    paths = args.slice(0, k < 0 ? args.length : k);
    if (!paths.length) paths = [{ text: '.', unread: false }];
  }
  if (!kind) return out;
  if (fed) out.push({ fed: true });
  const lone = [];
  for (let j = 0; j < paths.length; j++) {
    const a = paths[j];
    const t = a.text;
    if (name === 'dd') {
      if (/^of=/i.test(t)) lone.push({ ...a, text: t.slice(3) });
      continue;
    }
    if (t.startsWith('-')) {
      if (PS_VALUE.has(t.toLowerCase())) j++;
      else if (/^--?[\w-]+=/.test(t)) lone.push({ ...a, text: t.slice(t.indexOf('=') + 1) });
      continue;
    }
    if (CMD_SWITCHES.has(name) && /^\/[a-z]+(?::\S*)?$/i.test(t)) continue;
    lone.push(a);
  }
  for (const word of lone) out.push({ word, kind });
  return out;
}

/** The commands that change the folder later commands on the line run in. */
const SHELL_CD = new Set(['cd', 'chdir', 'pushd', 'popd', 'set-location', 'sl', 'push-location', 'pop-location']);
/** HF2-OWNER (B3a): the most forms one word's brace lists may give before the word counts as unread (fail closed). */
const BRACE_MAX = 64;

/**
 * HF2-OWNER (B3a): a brace list as bash expands it: `{a,b}` gives each piece (nested lists too), a sequence `{1..3}` is a
 * wildcard for its one segment (its items hold no `/`). The word as written is kept too (a quoted brace is literal).
 * Null when it gives more than BRACE_MAX forms or a sequence holds a `/` (the word stays unread).
 */
function braceForms(text) {
  const out = new Set([text]);
  const todo = [text];
  while (todo.length) {
    const s = todo.pop();
    let open = -1;
    let close = -1;
    let commas = [];
    for (let i = 0; i < s.length && close < 0; i++) {
      if (s[i] !== '{') continue;
      let depth = 0;
      const at = [];
      for (let j = i; j < s.length; j++) {
        if (s[j] === '{') depth++;
        else if (s[j] === '}' && --depth === 0) {
          close = j;
          break;
        } else if (s[j] === ',' && depth === 1) at.push(j);
      }
      if (close < 0) break; // no closing brace: the rest is literal
      const body = s.slice(i + 1, close);
      if (at.length || /\.\./.test(body)) {
        open = i;
        commas = at;
      } else close = -1; // `{}` or `{x}`: literal, look further on
    }
    if (open < 0) continue;
    const head = s.slice(0, open);
    const tail = s.slice(close + 1);
    const pieces = [];
    if (commas.length) {
      let from = open + 1;
      for (const c of [...commas, close]) {
        pieces.push(s.slice(from, c));
        from = c + 1;
      }
    } else {
      if (/[/\\]/.test(s.slice(open + 1, close))) return null;
      pieces.push('*');
    }
    for (const p of pieces) {
      const next = `${head}${p}${tail}`;
      if (out.has(next)) continue;
      out.add(next);
      if (out.size > BRACE_MAX) return null;
      todo.push(next);
    }
  }
  // Only the forms with no list left are what the shell writes; the word as written stays as the literal reading.
  return [...out].filter((f) => f === text || !/\{[^}]*(?:,|\.\.)[^}]*\}/.test(f));
}

/**
 * HF2-OWNER (B3a): the paths a write target can stand for, or null when the guard cannot read it. A Windows 8.3 short
 * name (RUNNER~1, inside a path, never the word's start, where bash reads ~1 as the folder stack) stands for one segment,
 * so it reads as `*` there; a brace list gives its pieces (braceForms). A variable, a substitution, xargs, a leading
 * ~N or ~user stay unread: such a word can still name any folder.
 */
function targetForms(word) {
  if (word.unread || /^~[^/\\]/.test(word.text)) return null;
  const forms = /[{}]/.test(word.text) ? braceForms(word.text) : [word.text];
  if (!forms) return null;
  const out = [];
  for (const f of forms) {
    if (/^~[^/\\]/.test(f)) return null; // a piece that starts ~N or ~user (bash expands ~ after the braces)
    out.push(f.split(/([/\\])/).map((seg, k) => (k % 2 === 0 && /~\d/.test(seg) ? '*' : seg)).join(''));
  }
  return out;
}

/** PERM-12B-W: a cd-like command's new folder `{ cwd }`, `{ lost: true }` when unreadable, or null when no cd. */
function cdMove(cmd, cwd, platform) {
  const words = cmd.words.slice();
  while (words.length && SHELL_LEAD.has(words[0].text.toLowerCase())) words.shift();
  if (!words.length || !SHELL_CD.has(words[0].text.toLowerCase())) return null;
  const name = words[0].text.toLowerCase();
  if (name === 'popd' || name === 'pop-location') return { lost: true };
  const args = words.slice(1).filter((a) => !/^(?:-(?:[LPe@]|path|literalpath|passthru|stackname)|\/d)$/i.test(a.text));
  if (args.length > 1) return { lost: true };
  const a = args[0] ?? { text: '~', unread: false };
  if (a.text === '-' || GLOB.test(a.text)) return { lost: true };
  // HF2-OWNER (B3a): an 8.3 short name in the path (the CI runner's C:\Users\RUNNER~1\...) is a one-segment wildcard
  // in the new folder (targetForms); anything else the guard cannot read, a brace list included, loses the folder.
  const forms = targetForms(a);
  if (!forms || forms.length !== 1) return { lost: true };
  const form = shellPathForm(forms[0].replace(/^~(?=\/|\\|$)/, () => require('node:os').homedir()), platform);
  if (isAbsForm(form)) return { cwd: form };
  const next = cwd ? shellPathForm(`${cwd}/${form}`, platform) : form;
  if (!isAbsForm(next) && next.split('/')[0] === '..') return { lost: true };
  return { cwd: next };
}

/** PERM-12B r4: why a shell line's write may reach an owner record (an unread target, or targetReach), or null. */
function shellWriteReach(text, ctx, depth = 0) {
  let here = ctx;
  let lost = !!ctx.lost;
  for (const cmd of shellCommands(text)) {
    const move = cdMove(cmd, lost ? null : here.cwd, here.platform);
    if (move) {
      if (move.lost) lost = true;
      else if (!lost || isAbsForm(move.cwd)) {
        here = { ...here, cwd: move.cwd === '.' ? here.cwd : move.cwd };
        lost = false;
      }
      continue;
    }
    const head = cmd.words.map((x) => x.text.toLowerCase());
    const shell = (head[0] ?? '').replace(/\\/g, '/').split('/').pop().replace(/\.exe$/, '');
    const inner =
      /^(?:ba|z|da)?sh$/.test(shell) ? head.findIndex((x) => /^-[a-z]*c$/.test(x))
        : shell === 'cmd' ? head.findIndex((x) => x === '/c' || x === '/k')
          : /^(?:pwsh|powershell)$/.test(shell) ? head.findIndex((x) => /^-c(?:ommand)?$/.test(x))
            : -1;
    if (inner > 0 && depth < 2) {
      const rest = cmd.words.slice(inner + 1).map((x) => x.text).join(' ');
      const r = shellWriteReach(rest, { ...here, lost }, depth + 1);
      if (r) return r;
    }
    for (const t of writeTargets(cmd)) {
      if (t.fed) return 'from the shell to targets that come from stdin (xargs), which the guard cannot read';
      // HF2-OWNER (B3a): a brace list and an 8.3 short name are read as the paths they can stand for (targetForms), so
      // only a form that can reach a record asks; a variable, a substitution or a leading ~N still asks wherever it is.
      // AUD-B3-6 (B18): "$TMP/x" is the temp folder, which the guard knows (tempWord).
      const forms = targetForms(tempWord(t.word, here) ?? t.word);
      if (!forms) {
        return 'from the shell to a target only known when it runs (a variable, a substitution, a brace list or a ~N short name), which the guard cannot read';
      }
      for (const s of forms) {
        if (lost && !/^~(?=\/|\\|$)/.test(s) && !isAbsForm(shellPathForm(s, here.platform))) {
          return 'from the shell to a relative target after a cd the guard cannot read (a glob, a variable, popd or cd -)';
        }
        const reach = targetReach(s, t.kind, here);
        if (reach) return reach === 't' ? 'the session transcript folder from the shell' : 'the spent owner record, or a folder that holds it, from the shell';
      }
    }
  }
  return null;
}

/**
 * r2/r4: the ask for a shell line that writes the transcript folder or the spent record, or null: word by word
 * (shellWriteReach), then a wide text match (a mark named by a redirect, or with a writing command). Limit: a path
 * built at run time is not seen (plugin/docs/redteam.md RT-41).
 */
function ownerRecordShellFinding(command, { transcript = null, folderOf = null, cwd = null, platform = process.platform, tmp = undefined, env = process.env } = {}) {
  const text = String(command ?? '');
  if (!text) return null;
  const path = require('node:path');
  const { dir, spent } = ownerRecordPlaces(transcript, folderOf);
  const ask = (what) => ({ decision: 'ask', rule: 'owner-record-write', approval: true, reason: recordReason(what) });
  const places = [];
  if (dir) places.push(['t', shellPathForm(dir, platform)]);
  if (spent) places.push(['s', shellPathForm(spent, platform)]);
  let structural;
  try {
    const temp = tmp === undefined ? require('node:os').tmpdir() : tmp;
    structural = shellWriteReach(text, {
      places,
      cwd: typeof cwd === 'string' && cwd ? shellPathForm(cwd, platform) : null,
      platform,
      tmp: typeof temp === 'string' && temp ? temp : null,
      line: text,
      env,
    });
  } catch {
    structural = 'from the shell in a form the guard could not read'; // error-ignored: unreadable, so it asks (fail closed)
  }
  if (structural) return ask(structural);
  // The spent record by its folder name, wherever the data folder is (also as Git Bash writes the drive, /c/...).
  const marks = ['.claude/projects', SPENT_DIR];
  if (dir) {
    const slug = path.basename(dir).toLowerCase();
    if (slug.length >= 3) marks.push(slug);
    const sid = path.basename(transcript).replace(/\.jsonl$/i, '').toLowerCase();
    if (sid.length >= 8) marks.push(sid);
  }
  const form = text.replace(/["'`]/g, '').replace(/\\/g, '/').toLowerCase();
  const names = (s) => marks.some((m) => s.includes(m));
  if (!names(form)) return null;
  const redirect = [...form.matchAll(RECORD_REDIRECT)].some((r) => names(r[1]));
  if (!redirect && !RECORD_WRITES.test(form)) return null;
  return ask('the session transcript folder or the spent owner record from the shell');
}

/**
 * A change log entry's `{ owner_said }` when by is owner or theBoard and a line was given (RAVENSEAT_OWNER_SAID).
 * LOCK-GUARD-1 r4 (security M3): `owner_said_unverified: true` too when the guard recorded the line as none of the
 * owner's chat lines (saidUnverified). `folder`: the data folder (default: lib/queueConfig.js dataFolder, read only for
 * the line from the environment).
 */
function ownerSaidEntry(by, said = undefined, { folder = undefined } = {}) {
  if (!OWNER_WORDS.has(String(by ?? '').trim().toLowerCase())) return {};
  const fromEnv = said === undefined;
  const line = fromEnv && typeof process !== 'undefined' ? process.env?.[OWNER_SAID_ENV] : said;
  const t = ownerSaidText(line);
  if (!t) return {};
  let dir = folder;
  if (dir === undefined && fromEnv) {
    try {
      dir = require('./queueConfig.js').dataFolder();
    } catch {
      dir = null; // error-ignored: no data folder, no mark
    }
  }
  return saidUnverified(dir, line) ? { owner_said: t, owner_said_unverified: true } : { owner_said: t };
}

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
  CRITICAL,
  LINE_ONLY,
  OWNER_ANSWER_COMMANDS,
  OWNER_ONLY,
  CHAT_PATH_NOTE,
  chatCall,
  applyFileIds,
  lineNamesGrantTask,
  bangLine,
  BANG_LINE_NOTE,
  timeBudgetAnswer,
  keepsDecisionAfterBudget,
  bareOwnerLine,
  callKey,
  editGrantsProtected,
  grantDialogOn,
  GRANT_DIALOG_NOTE,
  OWNER_SAID_FLAG,
  OWNER_SAID_ENV,
  OWNER_SAID_MAX,
  ownerSaidText,
  ownerSaidSplit,
  cliValues,
  ownerSaidEntry,
  ownerLineOf,
  ownerLineOfTranscript,
  ownerAnswerOf,
  ownerAnswerOfTranscript,
  assentMode,
  lineNamesCall,
  askedIds,
  callIds,
  sameOwnerLine,
  readingNamesGrant,
  settleOwnerSpends,
  looseAssentOf,
  questionPart,
  ASSENT_KEEP_MS,
  SPENT_DIR,
  spendOwnerLine,
  ownerAnswerOptions,
  closeChatAsks,
  holdOwnerSpend,
  releaseOwnerSpend,
  ownerRecordWriteFinding,
  ownerRecordShellFinding,
  ASK_MODES,
  DENY_MODES,
  setupOf,
  queueWorkOn,
  queueWorkInFolder,
  writtenGroupsOf,
  forMode,
  awayDeny,
  taskIdsOf,
  overrideOf,
  overrideFinding,
  takeOwnerLineNotes,
  AUTO_SAID_FILE,
  lineNamesGrant,
  boardApi,
  controlWriteFinding,
  broadMatcher,
  permissionHookFindings,
  ownerTextOutsideFrames,
  singleQuotedLiteral,
};
