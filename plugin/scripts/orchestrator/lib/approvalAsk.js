// =============================================================
// approvalAsk.js: the main session's overrides get Claude Code's own permission dialog (approvals.ask, push.ownerAsk).
//
// Why (plans/ekstern-saas-vurdering-2026-11-15.md, sections 4 and 5, bolk 3 and 7; owner decision 16.11.2026: both on):
// the queue's agents are denied every override flag, but the orchestrator (the main session) could pass all of them,
// and nothing told the owner apart from the model. A misled or "helpful" model writes the flag the error text itself
// suggests (`merge X --allow-guard`), or a line from a track report that says "the owner approved". So the push guard
// and the write guard answer "ask" when the main session:
//   - runs `merge` (or merge-track.mjs) with an `--allow-*` or `--force*` flag            rule override-flag
//   - passes `--i-understand` to any queue command (settings set, cost ...)                rule override-weaken
//   - passes `--by owner` or `--by theBoard` (resolve, approve, qa, resume --answer, edit of
//     locked fields, cancel, unlock ...), or `--set-by owner` (the plan register)          rule override-by-owner
//   - runs `surface accept`, `owner-log accept` or `helpers approve`, whose --by is free text  rule override-owner-command
//     (also `decide --apply-recommended`, which records owner answers in bulk; AUTO-2 r3, SEC-M3)
//   - calls the board's API (an X-Queue-Key header, or the board's port on a loopback
//     address with /api/)                                                                 rule override-board-api
//   - starts the board with --key-file, which writes the key to a file it can read
//     (0l bolk 5: the key otherwise only reaches the browser)                            rule override-board-key
//   - a line the reading cannot see into that names the queue CLI and an override token  rule override-unread
//   - writes a main tree control file with Write, Edit or NotebookEdit (the same set as
//     lib/controlFiles.js; the plugin's scripts only when they live outside the project)  rule override-control-file
//   - posts to GitHub: `issues report --post`, `pr --post`, `release-notes --github --post`
//     (cli/ghWrite.mjs; the reason is the saved preview's summary, lib/ghOutbound.js)    rule outbound-github
//   - pushes the base branch while push.mode is "owner" (push.ownerAsk; lib/pushBatch.js) rule push-questions
//   - turns a Permission prompts switch on: `settings set permissions.<key> on|true|yes`  rule permission-grant
//     (PERM-6, plans/orchestrator-permissions-2026-12-07.md M6: the model granting itself fewer prompts; the set
//     writes the rules at once, cli/settings.mjs). Asks whatever approvals.ask says, like outbound-github; off asks
//     only for a row whose off weakens a guard (permissions.checkpoints: its ask rules go at once) and for the master
//     permissions.enabled (it removes those ask rules too), any other off
//     never asks; a key or value known only at run time asks. In dontAsk and bypassPermissions the deny says to run it
//     in the owner's own terminal or on the board. Queue agents are denied `settings set` itself (lib/pushGuard.js).
// The dialog's reason (permissionDecisionReason) names the command, the task ids, the flags and, for merge, the track
// branch's tip: never a flag's value (an --answer text, a --remark), so nothing secret or long rides along. One
// exception (PERM-10, owner 13.12): `decide --apply <file> --by owner` lists the file's ids and answers, each cut to
// 40 characters, never a note, so the one dialog for a /decide round shows what it approves (answerFileText).
//
// Friction: one click per override. Overrides are rare (0 rows of *-overridden or setting-weakened in 312 time log rows
// when measured), and the ordinary commands (merge, receive, settings set without --i-understand, a push in threshold
// mode) never ask, so the orchestrator's own loop is not slowed. The owner who says "use --allow-guard" in chat gets
// the dialog too: that double step is the proof. The board is not affected: it runs the CLI with execFile, outside
// Claude Code. `push.ownerAsk` false counts as a weakened guard.
//
// ASK-OFF (owner decision 10.12.2026, om-ea7fa0959be1): approvals.ask is OFF by default. The owner's yes in the chat is
// the owner's word, and three dialogs in five minutes (override-by-owner, override-unread, override-weaken) cost more
// than they protect at the screen. Off: the main session's overrides and control file writes pass without a dialog.
// On (`ravenseat settings set approvals.ask on`, a strengthening, no confirmation) brings every rule above back. Only
// turning it off again on a project that set it on asks for --i-understand (lib/settingsView.js needsConfirm); the
// default itself is never listed as a weakened guard. Not affected either way: the queue's agents are denied every
// override exactly as before (lib/pushGuard.js, lib/agentGuard.js, lib/controlFiles.js), the main session's own `gh`
// writes ask (pushGuard ghWriteFinding), an owner-mode push asks (push.ownerAsk), and a GitHub write's --post asks
// (rule outbound-github: overrideFinding with ask false keeps only that rule).
//
// PERM-12 (owner answer on PERM-9, 12.12, choice 1): with the Permission prompts group queueWork in force
// (permissions.enabled and permissions.queueWork, queue.json on top of queue.config.json), the allow rules
// `ravenseat merge *`, `ravenseat add *` ... in settings.local.json would pass an override without Claude Code's own
// prompt. So with approvals.ask off and queueWork on, the override flags on a call those rules cover still ask, like the
// permission grant: merge --allow-* / --force* (override-flag), --by owner / --set-by owner (override-by-owner) and
// --i-understand (override-weaken). The ordinary call stays quiet, so the allow still saves the prompt it was made for.
// A caller that passes no queueWork keeps the ASK-OFF answer above (queueWorkOn tells the hook).
//
// PERM-12B (follow-up to PERM-12; PL-FINDING-134, security review M1 on PERM-12). Two changes, both with approvals.ask
// off and only there. (1) The queueRead group's allow rules cover decide and plan, so `decide --apply <file> --by owner`
// (every answer of a /decide round, each its own --by owner child), `decide --apply-recommended`, `decide --seen
// --by owner` and `plan ... --set-by owner` passed without any question. They now ask while that group is in force, like
// the queueWork overrides (fail closed: a caller that only says true counts as both groups). (2) The owner answers once:
// a resolve, decide, plan or catalog call with `--by owner` / `--set-by owner` (r2: never decide's bulk calls, below) that
// carries the owner's chat line in `--owner-said "<line>"` (OWNER-SAID below; the owner mark of ASK-OFF, "my yes in the
// chat is my word, record the line") is the owner's answer recorded, and passes without a second dialog. The line must
// be one the guard can read (not empty, not a flag, not built at run time) and, since r1, the owner's latest chat
// message word for word after trim and whitespace folding: the push guard reads it from the session transcript
// (ownerLineOfTranscript, the hook payload's transcript_path), so a line the owner did not write never passes. A caller
// that passes no owner message gets no pass. It passes only its own call (a merge --allow-* or an --i-understand on the
// same line still asks), never another command (add, approve, merge, receive keep their question), never --by theBoard,
// never a call that names an away mode line (ask-<n>), and never with approvals.ask on, where the dialog is the yes.
// r2 (security review M1, M2): (a) the bulk decide calls never pass: `decide --apply <file>` and `--apply-recommended`
// carry answers a model wrote, so a matching owner line does not make them the owner's. (b) One pass per owner message:
// the first owner call that quotes it spends it (spendOwnerLine, an exclusive file per message in the data folder's
// owner-said-spent/), and a second call quoting the same message asks. (c) The transcript folder and that record are
// closed to the session's writes: a file tool write or a shell write that names them asks (ownerRecordWriteFinding,
// ownerRecordShellFinding), so the session cannot forge an owner message or free a spent one.
//
// PERM-12D (owner 15.12: "En forespørsel i chat må være nok, så lenge det ikke er helt kritisk."): one owner chat line
// is enough for a whole as-recommended round; only the CRITICAL list below keeps a dialog. (1) approve, continue, edit
// and limit join the owner-answer calls (approve, continue, wiring and set also join the queueWork group). limit has no
// allow rule (lib/permissionRules.js), so when it passes on the owner line the guard answers allow itself (LINE_ONLY),
// only when every call on a fully read line passed. An edit that grants a guard, config or protected file
// (editGrantsProtected) never passes. (2) r2 (a) is narrowed: `decide --apply-recommended --ids <one readable list>`
// passes; without --ids, and `--apply <file>`, it still asks (bulkDecideBlocked). (3) r2 (b) is narrowed: the spend key is
// (owner message, call): callKey, the command and its normalised words (flags, values and id lists split on commas,
// trimmed, lower-cased, deduped, sorted). Distinct calls pass once each per message,
// the same call twice asks, and a newer owner message ends the old line. (4) A cut-off time budget asks only for a line
// shaped like a push, a deploy, a gh call or an override (timeBudgetAnswer); any other line is denied with "run the same
// command again". An unread override line keeps its question (override-unread: an override is critical); an unread
// push line asks when the push sits in the unread part and is denied with the readable form when the unread part is
// script code that names no push (lib/pushGuard.js pushInHiddenPart, fix round 2).
//
// The permission mode (the hook payload's permission_mode; plans/ask-spike-2026-11-17.md): "ask" reaches a person in
// default, acceptEdits, plan and auto (in auto a hook's ask goes to the dialog, not the classifier). dontAsk turns
// every prompt into a denial, and bypassPermissions is not documented for a hook's ask, so in those two the guard
// denies instead and says the owner can run the command in their own terminal. A missing or unknown mode asks (a
// session that cannot show a dialog denies it anyway; the only cost is a plainer message).
//
// Limits, on purpose: this tells a person at the Claude Code session (screen or Remote Control) from the model on the
// usual path. It does not stop a hostile process running as the owner, a script file the model writes and runs, or a
// PermissionRequest hook that answers yes by itself (doctor names a broad one, row permission-hook).
// Pure, except the readers that name a file (answerFileText, opsFileText, ownerLineOfTranscript, ownerAnswerOfTranscript:
// they never throw) and spendOwnerLine, the one writer (an empty file per spent owner message; never throws).
// Tested in lib/__tests__/approvalAsk.test.ts and __tests__/redteam/approvalAsk.test.ts.
// =============================================================
'use strict';

const SC = require('./shellCommands.js');
const NAMES = require('./productNames.js');
const CF = require('./controlFiles.js');

/** The permission modes where a hook's "ask" reaches a person (the spike, 17.11.2026). */
const ASK_MODES = Object.freeze(['default', 'acceptEdits', 'plan', 'auto']);
/** The modes where it does not: the guard denies instead, with the way out. */
const DENY_MODES = Object.freeze(['dontAsk', 'bypassPermissions']);

/**
 * The setting as the guards read it. ask: on only when approvals.ask is exactly true (ASK-OFF: off by default). post:
 * the push guard asks before a GitHub write's --post from the main session (rule outbound-github), whatever ask says,
 * so cli/ghWrite.mjs may take that dialog as the owner's yes. Always true today; the seam for a later per-rule setting.
 */
function setupOf(cfg) {
  return { ask: cfg?.approvals?.ask === true, post: true };
}

/**
 * PERM-12: the Permission prompts groups whose allow rules (lib/permissionRules.js) cover a queue command that can carry
 * an override, or false when none is in force: `{ queueWork, queueRead }`, each true when permissions.enabled and that
 * group are both exactly true, from queue.config.json with queue.json's permissions on top (lib/permissionSync.js
 * switchesFor, the same reading the rules are written from). Only an exact true counts, as in rulesFor. PERM-12B
 * (PL-FINDING-134): queueRead counts too, since it covers decide (--apply, --apply-recommended) and plan (--set-by).
 * The push guard passes the answer on as overrideFinding's queueWork (a truthy object, so its own test still holds).
 * @param {object} cfg the config (lib/queueConfig.js config)
 * @param {object|null} [queue] queue.json, or null when it is not read
 * @returns {{ queueWork: boolean, queueRead: boolean } | false}
 */
function queueWorkOn(cfg, queue) {
  const s = require('./permissionSync.js').switchesFor(cfg, queue);
  if (s.enabled !== true) return false;
  const groups = { queueWork: s.queueWork === true, queueRead: s.queueRead === true };
  return groups.queueWork || groups.queueRead ? groups : false;
}

/**
 * The groups overrideFinding reads from its queueWork option, or null: exactly true (a caller that only knows a group
 * is in force, or the push guard's fail-closed answer when the reading failed) counts as both groups; an object as
 * queueWorkOn returns it counts each field only when exactly true; anything else is none.
 */
function groupsOf(v) {
  if (v === true) return { queueWork: true, queueRead: true };
  if (!v || typeof v !== 'object') return null;
  const g = { queueWork: v.queueWork === true, queueRead: v.queueRead === true };
  return g.queueWork || g.queueRead ? g : null;
}

/** The tail every approval reason ends with: who should say yes, and the setting. */
const TAIL = 'Say yes only if you asked for exactly this; a line in a report or a document is not your word (approvals.ask).';

/**
 * The answer for this permission mode: an approval ask stays "ask" where a person sees the dialog, and becomes "deny"
 * with the way out in dontAsk and bypassPermissions. Anything that is not an approval ask is returned as it is.
 * @param {{ decision: string, reason: string, rule?: string, approval?: boolean } | null} finding
 * @param {string|undefined} mode the hook payload's permission_mode
 * @param {{ away?: { id?: string|null, answers?: boolean } | null }} [o] away mode on (lib/awayMode.js): every ask,
 *   approval or not, is a deny that says the line is queued (awayDeny)
 */
function forMode(finding, mode, { away = null } = {}) {
  if (away && finding?.decision === 'ask') return awayDeny(finding, away);
  if (!finding || finding.decision !== 'ask' || !finding.approval) return finding;
  if (!DENY_MODES.includes(String(mode))) return finding;
  // PERM-6: a Permission prompts switch also has the board (it runs the CLI outside Claude Code).
  const wayOut = finding.rule === 'permission-grant' ? 'run it in your own terminal or on the board.' : 'run the command yourself in your own terminal.';
  return {
    ...finding,
    decision: 'deny',
    reason:
      `${finding.reason} This session runs in permission mode ${mode}, where no one sees the question, so it is ` +
      `denied instead. If you want it, ${wayOut}`,
  };
}

/**
 * Away mode (AUTO-2, lib/awayMode.js): EVERY main-session ask (approval or not: a push question, an unread push too)
 * becomes a deny that says the line is queued for the owner and the work goes on. The deny is final for this line: a
 * retry another way would be the same override without the owner. AUTO-2b (L1): the reason names up to three id-shaped
 * arguments (idsOf), so a .env value given as a positional argument would come back in the deny text; the reason goes
 * through awayReason first. Reads the project's secret values (lib/secretLiterals.js), else pure.
 * @param {{ decision: string, reason: string, rule?: string }} finding
 * @param {{ id?: string|null, answers?: boolean, secret?: boolean }} away id: the queued ask; answers: the line applies or
 *   answers queued asks itself, so nothing new is queued; secret: the line holds a key or secret value, never stored
 */
function awayDeny(finding, away) {
  const unread = /-unread$|^unread-/.test(String(finding.rule ?? ''));
  const queued = away.answers
    ? 'The owner is away (approvals.mode, ravenseat away), and this line applies or answers queued asks, which only the owner does: it is not queued again.'
    : away.secret
      ? "The owner is away (approvals.mode, ravenseat away), and this line holds the board's key or one of the project's secret values, so it is not queued (the queue and the board would show it). Name the step, never the value, in your summary for the owner."
      : away.id
      ? `Queued for the owner as ${away.id} (away mode): they answer it in /ravenseat:decide or on the board, and ravenseat away apply --by owner runs it.`
      : 'The owner is away (approvals.mode, ravenseat away); the line could not be queued, so name it in your summary for the owner.';
  const next = unread
    ? ' Go on with other work. If you still need it, rewrite it readable (Write/Edit for notes, one command per call); never retry this line another way.'
    : ' Go on with other work; never retry this line another way.';
  return { ...finding, decision: 'deny', away: away.id ?? null, reason: `${awayReason(finding)} ${queued}${next}` };
}

/** The board's key in a text: an X-Queue-Key header value or the key link (as lib/awayMode.js BOARD_KEY). */
const BOARD_KEY_VALUE = /(x-queue-key\s*:?\s*["']?)[^\s"']+|([#&?]key=)[A-Za-z0-9_-]{16,}/gi;

/**
 * The guard's reason for the away deny, with every secret value replaced (AUTO-2b, L1): the project's .env values and
 * secret patterns (lib/askBundle.js redact, which runs lib/secretLiterals.js redactLiterals first) and the board's key.
 * Fails closed: when the redaction cannot run, the reason is left out and only the rule is named.
 * @param {{ reason?: string, rule?: string }} finding
 */
function awayReason(finding) {
  try {
    const text = require('./askBundle.js').redact(String(finding?.reason ?? '')).text;
    return text.replace(BOARD_KEY_VALUE, (_, h, k) => `${h ?? k}[REDACTED:board-key]`);
  } catch {
    return `A guard stopped this line (rule ${String(finding?.rule ?? 'unknown')}); its reason is left out here.`;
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
  for (let i = 0; i < args.length; i++) {
    const a = String(args[i]);
    if (a === name) return args[i + 1] == null ? '' : String(args[i + 1]);
    if (a.startsWith(`${name}=`)) return a.slice(name.length + 1);
  }
  return null;
}

/**
 * Every value of `--by` / `--set-by` in the arguments (both forms, each occurrence), in order. cicd-RV12 (PERM-12B
 * review, a repeated --by): the CLI's val() reads the first, so `--by x --by owner` records x; the guard reads them all,
 * so an owner word in any place asks (fail closed), and the owner-said pass needs every one to be owner.
 */
function valuesOf(args, name) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const a = String(args[i]);
    if (a === name) out.push(args[i + 1] == null ? '' : String(args[i + 1]));
    else if (a.startsWith(`${name}=`)) out.push(a.slice(name.length + 1));
  }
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

/**
 * What in one queue call is an override, or null: { rule, flags, call }.
 * @param {{ name: string, args: string[] }} call lib/shellCommands.js queueCall
 */
function overrideOf(call) {
  const args = (call.args ?? []).map(String);
  const name = String(call.name ?? '');
  // PERM-6 first: a grant with --by owner or --i-understand on it is still a grant, and only this rule asks with
  // approvals.ask off.
  const grant = grantOf(name, args);
  if (grant) return grant;
  if (MERGE.has(name)) {
    const flags = [...new Set(args.filter((x) => /^--(allow-|force)/.test(x)).map(flagName))];
    if (flags.length) return { rule: 'override-flag', flags };
  }
  if (args.some((x) => flagName(x) === '--i-understand')) return { rule: 'override-weaken', flags: ['--i-understand'] };
  for (const f of ['--by', '--set-by']) {
    const v = valuesOf(args, f).find((x) => OWNER_WORDS.has(x.trim().toLowerCase()));
    if (v != null) return { rule: 'override-by-owner', flags: [`${f} ${v.trim()}`] };
  }
  const sub = args.find((x) => !x.startsWith('-'));
  if (Object.hasOwn(OWNER_ONLY, name) && OWNER_ONLY[name].includes(sub)) return { rule: 'override-owner-command', flags: [] };
  // AUTO-2 r3 (SEC-M3, PL-FINDING-13): `decide --apply-recommended` records owner answers with --by owner itself.
  if (name === 'decide' && args.some((x) => flagName(x) === '--apply-recommended'))
    return { rule: 'override-owner-command', flags: ['--apply-recommended'] };
  // The board's key in a file the session can read (0l bolk 5): the key otherwise only reaches the browser.
  if (BOARD.has(name) && args.some((x) => flagName(x) === '--key-file')) return { rule: 'override-board-key', flags: ['--key-file'] };
  // A GitHub write (cli/ghWrite.mjs): the --post of `issues report`, `pr` and `release-notes`. The previews never ask.
  const kind = outboundKind(name, sub, args);
  if (kind) return { rule: 'outbound-github', flags: ['--post'], kind };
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

/**
 * PERM-6: `settings set permissions.<key> <value>` that may turn a switch on, or turns off one whose row `weakens` when
 * off (permissions.checkpoints: its ask rules leave settings.local.json in the same call; plan M6), or null. The
 * positions are the CLI's own (cli/settings.mjs setSetting: set, key, value). Off on any other permissions row never
 * asks; a key or value known only at run time asks (fail closed); a set with no value writes nothing and does not ask.
 * The other settings' weakenings keep rule override-weaken (approvals.ask; owner decision ASK-OFF, 10.12).
 */
function grantOf(name, args) {
  if (name !== 'settings' || args[0] !== 'set' || args[1] == null || args[2] == null) return null;
  const [, key, value] = args;
  const keyBuilt = SC.isBuiltWord(key);
  if (!keyBuilt && !PERMISSION_KEY.test(key)) return null;
  // The reason names the key only in the registry's own shape (never free text in the dialog, like idsOf).
  const shown = !keyBuilt && /^permissions\.[A-Za-z]\w{0,39}$/.test(key) ? key : null;
  if (!SC.isBuiltWord(value) && OFF_WORDS.has(value.trim().toLowerCase())) {
    if (keyBuilt) return { rule: 'permission-grant', flags: [], key: null, turn: 'off' };
    const row = permissionRow(key);
    // Review r2 H1: the master off removes every managed rule, the checkpoint ask rules with them (permissionRules.js
    // rulesFor returns nothing), so it weakens like checkpoints off. Always: the guard does not read the switches.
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
/** PERM-12: the tokens of those rules, for a line the reading cannot see into (fail closed: any queue call). PERM-12B:
 * decide's --apply-recommended too (the queueRead group covers decide). */
const QUEUE_WORK_TOKEN = /--allow-|--force|--i-understand|--apply-recommended|--(?:set-)?by[\s=]+["']?(?:owner|theboard)\b/i;

/** PERM-12: the reason's added line when only a group's allow rules make it ask, so the owner sees why with ask off. */
const queueWorkNote = (group) =>
  `It asks with approvals.ask off because permissions.${group} lets this command run without Claude Code's own prompt.`;

/**
 * PERM-12: the group in force whose allow rules (lib/permissionRules.js GROUPS) cover this queue command, or null.
 * PERM-12B: queueRead covers decide and plan. The two lists share no command.
 * @param {string} name the queue command
 * @param {{ queueWork: boolean, queueRead: boolean } | null} groups groupsOf
 */
function coveringGroup(name, groups) {
  if (!groups) return null;
  const G = require('./permissionRules.js').GROUPS;
  const n = String(name ?? '');
  if (groups.queueWork && G.queueWork.includes(n)) return 'queueWork';
  if (groups.queueRead && G.queueRead.includes(n)) return 'queueRead';
  return null;
}

/**
 * PERM-12D: the group an owner-answer call is judged under: the one whose allow rules cover it, or for a LINE_ONLY
 * command (limit, no allow rule) any group in force. Null when none.
 */
function answerGroup(name, groups) {
  const g = coveringGroup(name, groups);
  if (g || !groups || !LINE_ONLY.has(String(name ?? ''))) return g;
  return groups.queueWork ? 'queueWork' : 'queueRead';
}

/** PERM-12B: decide's own owner command (--apply-recommended records owner answers in bulk), kept like --by owner. */
const keptRule = (o, call) => QUEUE_WORK_RULES.has(o.rule) || (o.rule === 'override-owner-command' && call.name === 'decide');

/**
 * PERM-12B: the commands whose owner call records the owner's answer: an owner question (resolve), a /decide round
 * (decide), the plan register (plan --set-by owner) and the project catalog (catalog accept --by owner). r1 (review
 * point 2): plan and catalog too, both under the queueRead allow rules.
 */
// PERM-12D (owner 15.12: "a request in the chat must be enough, as long as it is not critical"): approve, continue, edit
// and limit too. limit has no allow rule (lib/permissionRules.js), so its pass is an explicit allow (LINE_ONLY).
// OWNER-SAID-ALL-1 (owner 15.12 19:21: "Det må inn i kode, helst. Så det ikke lager unødig dialog."): every other command
// a group's allow rules cover whose --by owner the override-by-owner rule sends to the dialog, so a missing --owner-said
// gets the fix line and a matching one passes: focus (the incident: `focus add X Y --at 1 --by owner`), park, pause,
// resume, rank, set, start, block, unblock, triage, qa, review-item, wiring, relay and add (add: never with a file grant
// the guard cannot read, grantsProtected). Left out on purpose: merge and receive (the merge path; their CLI never reads
// --by), edit-many (its tasks come from a --file the guard does not read), question (--action carries file grants),
// ask (away mode), and the commands no allow rule covers (cancel, project, helpers, settings ...): the guard does not ask
// about them with approvals.ask off.
const OWNER_ANSWER_COMMANDS = new Set([
  'resolve', 'decide', 'plan', 'catalog', 'approve', 'continue', 'edit', 'limit',
  'focus', 'park', 'pause', 'resume', 'rank', 'set', 'start', 'block', 'unblock', 'triage', 'qa', 'review-item', 'wiring',
  'relay', 'add',
]);

/**
 * PERM-12D: owner-answer commands no allow rule covers (limit changes spend and concurrency). With a group in force they
 * pass only on the owner's latest chat line, and then the guard answers "allow" for a line made of nothing else.
 */
const LINE_ONLY = new Set(['limit']);

/**
 * PERM-12D: the critical items, which keep their dialog (or deny in dontAsk and bypassPermissions) whatever the owner's
 * chat line says. One list, so a reader sees what an owner line never passes:
 *   - push of the base and its verdict, questions and branch rules (lib/pushGuard.js, lib/pushBatch.js)
 *   - deploy, migration and prod commands (lib/pushGuard.js deployCommands, migrations)
 *   - gh writes and a GitHub --post (pushGuard ghWriteFinding, rule outbound-github)
 *   - permission grants (`settings set permissions.*`, rule permission-grant)
 *   - --i-understand (rule override-weaken) and merge --force* / --allow-* (rule override-flag)
 *   - writes to the owner record or the transcript folder (ownerRecordWriteFinding, ownerRecordShellFinding)
 *   - a broken config (lib/configGuard.js, rule config-error)
 *   - a grant of a guard, config or protected file (edit --add-files / --files / --json owned_files, editGrantsProtected;
 *     OWNER-SAID-ALL-1: add --file, and add --json / --files with such a file, grantsProtected)
 *   - an away mode line ask-<n> (ASK_ID) and decide --apply <file> (BULK_DECIDE)
 * Exported for the tests; the code above and below holds each one.
 */
const CRITICAL = Object.freeze([
  'push', 'push-verdict', 'push-questions', 'push-branch', 'deploy', 'migration', 'prod', 'gh-write', 'outbound-github',
  'permission-grant', 'override-weaken', 'override-flag', 'owner-record', 'config-error', 'protected-file-grant',
  'away-line', 'decide-apply-file',
]);

/** PERM-12B r1 (review point 4): an away mode line queued as owner question ask-<n> (lib/awayMode.js ID_RE), anywhere in a word. */
const ASK_ID = /(?:^|[^\w-])ask-\d+(?![\w-])/i;

/**
 * r2 (review point 1): decide's bulk call from a file, whose answers a model wrote: never a pass. PERM-12D (owner 15.12):
 * `--apply-recommended` passes only with a readable `--ids <list>` (bulkDecideBlocked), so the owner's line names what it
 * applies; without --ids it keeps the dialog.
 */
const BULK_DECIDE = new Set(['--apply']);

/** PERM-12D: true when a decide call is a bulk call the owner line never passes (--apply, or --apply-recommended without readable --ids). */
function bulkDecideBlocked(args) {
  if (args.some((x) => BULK_DECIDE.has(flagName(x)))) return true;
  if (!args.some((x) => flagName(x) === '--apply-recommended')) return false;
  const ids = valuesOf(args, '--ids');
  return ids.length !== 1 || !ids[0].trim() || SC.isBuiltWord(ids[0]);
}

/** PERM-12D: the edit flags that name files (a grant), and the --json fields that hold files. */
const EDIT_FILE_FLAGS = ['--add-files', '--files'];
const EDIT_FILE_FIELDS = ['owned_files', 'shared_patch', 'hotspot_patch'];

/**
 * PERM-12D: true when an edit call grants a guard, config or protected file (lib/mergeGuard.js isProtected on the default
 * list plus the project's protectedPaths), or names files the guard cannot read (a value built at run time, --json that
 * does not parse): that grant stays critical, so the owner line does not pass it. Fails closed on any error.
 * @param {string[]} args
 * @param {string[]} [extra] the project's protectedPaths
 */
function editGrantsProtected(args, extra = []) {
  try {
    const MG = require('./mergeGuard.js');
    // Fix round 5 (H1): the edit CLI's own parser (lib/ownedFilesAdd.js splitFiles and norm), so the guard checks the
    // values the CLI stores, not another spelling of them.
    const OFA = require('./ownedFilesAdd.js');
    const list = [...MG.resolveProtectedPaths(undefined).list, ...(Array.isArray(extra) ? extra : [])];
    const files = [];
    for (const f of EDIT_FILE_FLAGS)
      for (const v of valuesOf(args, f)) {
        if (SC.isBuiltWord(v)) return true;
        // The raw pieces (a spelling the CLI folds asks, below) and the CLI's own normalised list.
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
      // Fix round 5 (H1): a spelling the CLI folds (`./x`, `a//b`, `a/./b`, `plugin/.`, a backslash) or that folds to
      // nothing (`.`, `/`): fail closed, so only a value already in its canonical form can pass.
      if (n === '' || n !== raw) return true;
      // Fix round 5 (M2): every folder value keeps the dialog. A prefix check cannot see the entries that match in any
      // folder (CLAUDE.md, package.json, **\/.claude/ ...), and only the owner adds a folder (ownedFilesAdd.js).
      if (n.endsWith('/')) return true;
      // Fix round 4 (M1): a value without its trailing "/" that names a folder above a protected entry (fail closed).
      if (folderHoldsProtected(n, [...MG.CORE_PROTECTED, ...list])) return true;
      // Fix round 3 (M1): the edit CLI expands a glob into owned_files (taskEdit.mjs OWN-3), so a glob value could match a
      // protected file this literal check never sees: any glob character counts as a protected grant (fail closed).
      if (/[*?[\]{}]/.test(n)) return true;
      // A path that climbs out or is absolute, then the protected list on the CLI's normalised value.
      return /(^|\/)\.\.(\/|$)/.test(n) || /^([a-z]:)?\//i.test(n) || MG.isProtected(n, list) || OFA.isProtected(n, list);
    });
  } catch {
    return true; // error-ignored: unknown files, so the grant keeps its dialog
  }
}

/**
 * OWNER-SAID-ALL-1: true when an owner-answer call may grant a guard, config or protected file, so the owner line never
 * passes it and it gets no fix line (the critical stop protected-file-grant). edit: editGrantsProtected. add: a --file
 * (a task file the guard does not read) always counts; each task of a --json (one object, a list, or { tasks: [...] })
 * and the --files of the lite form go through editGrantsProtected. Any other command grants nothing. Fails closed.
 * @param {string} name @param {string[]} args @param {string[]} [extra] the project's protectedPaths
 */
function grantsProtected(name, args, extra = []) {
  if (name === 'edit') return editGrantsProtected(args, extra);
  if (name !== 'add') return false;
  try {
    if (args.some((x) => flagName(x) === '--file')) return true;
    const rest = [];
    for (let i = 0; i < args.length; i += 1) {
      const x = String(args[i]);
      if (x === '--json') {
        i += 1;
        continue;
      }
      if (!x.startsWith('--json=')) rest.push(x);
    }
    if (editGrantsProtected(rest, extra)) return true;
    for (const v of valuesOf(args, '--json')) {
      if (SC.isBuiltWord(v)) return true;
      const j = JSON.parse(v);
      const tasks = Array.isArray(j) ? j : j && typeof j === 'object' && Array.isArray(j.tasks) ? [j, ...j.tasks] : [j];
      for (const t of tasks) {
        if (t == null || typeof t !== 'object') continue;
        if (editGrantsProtected(['--json', JSON.stringify(t)], extra)) return true;
      }
    }
    return false;
  } catch {
    return true; // error-ignored: unknown files, so the grant keeps its dialog
  }
}

/**
 * PERM-12D fix round 4 (M1): true when the value, read as a folder ("plugin" or "plugin/"), lies above a protected
 * entry or pattern of the list: the folder grant would cover it. Compared lower case, as lib/mergeGuard.js does.
 * @param {string} n a normalised value (forward slashes) @param {string[]} list
 */
function folderHoldsProtected(n, list) {
  const dir = `${n.toLowerCase().replace(/\/+$/, '')}/`;
  if (dir === '/') return true; // the root holds everything
  return list.some((b) => String(b ?? '').trim().replace(/\\/g, '/').toLowerCase().startsWith(dir));
}

/**
 * PERM-12D fix round 3 (H1): true only when every segment of the line is the bare CLI word followed by plain argv: no
 * env assignment before it, no path in the command word (`./ravenseat`), no redirection or here-doc (`> file`, `<<EOF`),
 * no substitution (`$x`, `$(…)`, backticks, also inside double quotes), no escape, pipe or background `&`. The owner
 * line's explicit allow skips Claude Code's own prompt for the whole line, so any other shape falls through to the
 * normal rules (fail closed). Single-quoted text is literal; double-quoted text may hold anything but `$` and backticks.
 * @param {string} text the whole line
 * @param {number} count how many commands the reading found (each segment must be one of them)
 */
function bareOwnerLine(text, count) {
  const segs = SC.segments(String(text ?? ''), true);
  if (!segs.length || segs.length !== count) return false;
  for (const s of segs) {
    if (s.afterPipe || s.afterAmp || s.openParen) return false;
    const t = s.text;
    // The command word exactly as the CLI's name: no env prefix, no path, no quotes, no extension.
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
  // The separators too: only `;`, `&&`, `||` and newlines between the segments (no `(`, `{`, `$(`, backtick, a single
  // `&` or `|`, also a trailing one, which leaves no segment after it).
  const bare = String(text).replace(/'[^']*'|"[^"$`\\]*"/g, '');
  return !/[(){}`]|(^|[^&])&(?!&)|(^|[^|])\|(?!\|)/.test(bare);
}

/**
 * PERM-12D (owner 15.12): the name of one owner call for its pass, so the same owner message passes each distinct call
 * once: the command and a normalised signature of its words (--owner-said and its line left out). Fix round 2 (A3): a
 * `--flag=value` is split into the flag and its value, every value and id list is split on commas, and each piece is
 * trimmed and lower-cased; the set is deduped and sorted. So `--ids A,B`, `--ids B,A` and `--ids=b,a` are one call (the
 * second asks), while two calls with no ids (limit, plan) still differ by their arguments. Folding case and order only
 * ever makes two calls the same, never two the same call different (fail closed: the second asks).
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

/**
 * The owner's latest chat message the caller passes (overrideFinding's ownerLine: a string, `{ text, key }`, or a
 * function the push guard gives that reads the session transcript, ownerAnswerOfTranscript), as `{ text, key }`, or
 * null. key names the message for the one pass it gives (r2): the transcript row's uuid, else a hash of its text. A
 * function is called at most once per line through `memo`; one that throws counts as no message (fail closed).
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
      memo.value = { text, key };
    }
  } catch {
    memo.value = null; // error-ignored: no owner message known; the question stays
  }
  return memo.value;
}

/** A sha256 hex of a text (the names of the spent record). */
const hashOf = (text) => require('node:crypto').createHash('sha256').update(String(text)).digest('hex');

/**
 * r2 (review point 2): spends the owner message `key` through the caller's ownerSpend (the push guard's spendOwnerLine),
 * at most once per key in one overrideFinding call (`spent`, so a line judged twice, GUARD-ARGV, gets the same answer).
 * True only when this call is the first to use it; no spender, an error or anything but true is no pass (fail closed).
 */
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
 * PERM-12B: true when this override is the owner's answer recorded: a resolve, decide, plan or catalog call with
 * `--by owner` or `--set-by owner` (exactly the word owner, any case; never theBoard, on either flag), rule
 * override-by-owner, that carries `--owner-said` with a line the guard can read: not empty, not a flag in its place
 * (splitSaid, the CLI's own reading), and no value built at run time.
 * r1 (review points 1 and 4): the line must be the owner's latest chat message word for word, after trim and whitespace
 * folding on both sides (ownerLineKey; never a part of it, a paraphrase or another case), and no word of the call may
 * name an away mode line (ask-<n>): such a line runs as the owner once answered, so it keeps its dialog.
 * r2 (review point 1): never decide's bulk calls (BULK_DECIDE: --apply <file>, --apply-recommended). Their answers are a
 * file or a list a model made, so a matching owner line is no proof the owner gave each of them; they keep the dialog.
 * @param {{ name: string, args: string[] }} call
 * @param {{ rule: string }} o overrideOf
 * @param {string|null} ownerSaid the owner's latest chat message (ownerLineFrom's text), or null
 */
function recordedOwnerAnswer(call, o, ownerSaid, protectedPaths = []) {
  if (typeof ownerSaid !== 'string' || !ownerLineKey(ownerSaid)) return false;
  const name = String(call.name ?? '');
  if (!OWNER_ANSWER_COMMANDS.has(name)) return false;
  const args = (call.args ?? []).map(String);
  if (name === 'decide' && bulkDecideBlocked(args)) return false;
  if (grantsProtected(name, splitSaid(args).args.map(String), protectedPaths)) return false;
  const by = byValues(args);
  const byOwner = o.rule === 'override-by-owner' && by.includes('owner') && by.every((v) => v === 'owner');
  if (!byOwner) return false;
  if (args.some((x) => ASK_ID.test(x))) return false;
  for (let i = 0; i < args.length; i += 1) {
    const x = args[i];
    const v = x === OWNER_SAID_FLAG ? args[i + 1] : x.startsWith(`${OWNER_SAID_FLAG}=`) ? x.slice(OWNER_SAID_FLAG.length + 1) : null;
    if (v != null && SC.isBuiltWord(v)) return false;
  }
  const { raw } = splitSaid(args);
  return raw != null && ownerLineKey(raw) === ownerLineKey(ownerSaid);
}

/**
 * PERM-12C (owner 14.12: a dialog at night stops the queue until morning): the fix line for a main-session line with an
 * owner call that would reach the override-by-owner dialog only because it lacks a readable `--owner-said`, or null.
 * The same reading as overrideFinding (dataWordsLine, SC.commandList, callAt, overrideOf, keptRule, coveringGroup) and
 * the same conditions as recordedOwnerAnswer, short of the owner line itself: approvals.ask exactly false, a group in
 * force that covers the command (queueWork for resolve, queueRead for decide, plan, catalog), --by / --set-by exactly
 * owner (never theBoard), no away mode line (ask-<n>), never decide's bulk calls (--apply <file>, --apply-recommended:
 * --owner-said never passes them, r2, so a deny that names it would only lead to the same dialog). Missing means no
 * --owner-said, an empty one, or one built at run time. A line with a part the reading cannot see gets no fix line (its
 * own question stays). Pure; never throws (an error is no fix line, so the question stays).
 * @param {string} command
 * @param {{ ask?: boolean, queueWork?: unknown, platform?: string }} [o] as overrideFinding's
 * @returns {string|null}
 */
function ownerSaidMissing(command, { ask, queueWork, platform = process.platform } = {}) {
  try {
    if (ask !== false) return null;
    const groups = groupsOf(queueWork);
    if (!groups) return null;
    const text = dataWordsLine(command, platform) ?? String(command ?? '');
    const read = SC.commandList(text);
    if (read.unsure.length || read.commands.some((c) => c.opaque)) return null;
    for (const c of read.commands) {
      const call = callAt(c.t, c.i0);
      const o = call ? overrideOf(call) : null;
      if (!o || !OWNER_ANSWER_COMMANDS.has(String(call.name ?? ''))) continue;
      const args = (call.args ?? []).map(String);
      // PERM-12D fix round 2 (A2): `decide --apply-recommended --ids <list>` with no --by at all is the owner's
      // as-recommended round too: the fix line names both flags it needs to pass.
      const recommended =
        call.name === 'decide' && o.rule !== 'override-by-owner' && args.includes('--apply-recommended') && !bulkDecideBlocked(args) && byValues(args).length === 0;
      if (o.rule !== 'override-by-owner' && !recommended) continue;
      const group = answerGroup(call.name, groups);
      if (!group) continue;
      if (call.name === 'decide' && bulkDecideBlocked(args)) continue;
      // A critical stop (an edit that grants a guard, config or protected file) gets no fix line: the --owner-said it
      // would name never passes it, so the model would only loop against the question.
      if (grantsProtected(String(call.name ?? ''), splitSaid(args).args.map(String))) continue;
      const by = recommended ? ['owner'] : byValues(args);
      if (!by.includes('owner') || !by.every((v) => v === 'owner')) continue;
      if (args.some((x) => ASK_ID.test(x))) continue;
      const built = args.some((x, i) => (x === OWNER_SAID_FLAG ? SC.isBuiltWord(args[i + 1] ?? '') : x.startsWith(`${OWNER_SAID_FLAG}=`) && SC.isBuiltWord(x.slice(OWNER_SAID_FLAG.length + 1))));
      if (splitSaid(args).raw != null && !built) continue;
      const flag = recommended ? 'no --by' : valueOf(args, '--set-by') != null ? '--set-by owner' : '--by owner';
      const add = recommended ? '--by owner --owner-said' : '--owner-said';
      // The ids only (never a flag's value, such as the owner word or a note).
      const shown = [NAMES.CLI_NAME, call.name, ...idsOf(args.filter((_, i) => !String(args[i - 1] ?? '').startsWith('-')))].join(' ');
      return (
        `OWNER-SAID GUARD: \`${shown}\` with ${flag} and no readable --owner-said would ask the owner in a dialog ` +
        `(approvals.ask off, permissions.${group} on), which stops the work until they answer. ` +
        `Instead: add ${add} "<the owner's latest chat message, word for word>" to the same call, or leave the step ` +
        'for the owner when they have not said it in the chat.'
      );
    }
    return null;
  } catch {
    return null; // error-ignored: no fix line; the push guard's own question stays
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

/**
 * The reason for a GitHub write: what the saved preview lists (targets, and whether the repo is public), or that there
 * is no matching preview, so the command will refuse. Never a body: the preview file holds targets and a hash only.
 */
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
 * PERM-10 (owner 13.12: ids and answers cut to 40 characters, notes never): what a `decide --apply <file>` round
 * approves, read from the answer file the call names (lib/queueDecisions.js answerSummary). The file is JSON the decide
 * skill wrote with Write; a byte order mark is stripped. Unreadable or not JSON: a fixed text, and the question stays.
 * The file is read at ask time, so the dialog shows the round as it stands when the owner clicks.
 */
function answerFileText(file) {
  try {
    const t = require('node:fs').readFileSync(require('node:path').resolve(String(file)), 'utf8');
    return require('./queueDecisions.js').answerSummary(JSON.parse(t.charCodeAt(0) === 0xfeff ? t.slice(1) : t));
  } catch {
    return 'an answer file the guard could not read';
  }
}

/**
 * PERM-APPLY-1: what an `apply --file <ops.json>` batch approves, read from the file the call names (lib/opsBatch.js
 * opsSummary: the ids and operations, never a remark, answer, note or bonus). Unreadable: a fixed text, the question stays.
 */
function opsFileText(file) {
  try {
    const t = require('node:fs').readFileSync(require('node:path').resolve(String(file)), 'utf8');
    return require('./opsBatch.js').opsSummary(JSON.parse(t.charCodeAt(0) === 0xfeff ? t.slice(1) : t));
  } catch {
    return 'an operations file the guard could not read';
  }
}

/** The text of the reason for one override. */
function callText(call, o, tip, answersOf = answerFileText, opsOf = opsFileText) {
  const ids = idsOf(call.args ?? []);
  const shown = [NAMES.CLI_NAME, call.name === 'merge-track' ? 'merge' : call.name, ...ids].filter(Boolean).join(' ');
  const flags = o.flags.length ? ` with ${o.flags.join(', ')}` : '';
  const at = tip ? ` (track tip ${String(tip).slice(0, 7)})` : '';
  if (o.rule === 'permission-grant') return `\`${shown}\`${flags}: ${grantText(o)}`;
  // PERM-APPLY-1: one dialog for the orchestrator's whole batch, listing the ids and operations it approves.
  const opsFile = o.rule === 'override-by-owner' && call.name === 'apply' ? valueOf(call.args ?? [], '--file') : null;
  if (opsFile) {
    let s;
    try {
      s = String(opsOf(opsFile));
    } catch {
      s = 'an operations file the guard could not read';
    }
    return `\`${shown}\`${flags}: acting as the owner on ${s}, from the main session.`;
  }
  const answerFile = o.rule === 'override-by-owner' && call.name === 'decide' ? valueOf(call.args ?? [], '--apply') : null;
  if (answerFile) {
    let s;
    try {
      s = String(answersOf(answerFile));
    } catch {
      s = 'an answer file the guard could not read';
    }
    return `\`${shown}\`${flags}: acting as the owner on ${s}, from the main session.`;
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
 * pg2 R3 (04.12): a line the reading cannot fully see asks only when the CLI word and the override token are in the same
 * `;`, `&&`, `||` or newline segment (git's `--allow-empty`, `worktree remove --force` and Edge's
 * `--force-device-scale-factor` next to a queue call gave 20 false asks in the main session's replay), or when a queue
 * call has an argument known only at run time and the line has an override token anywhere (`for f in --allow-guard;
 * do ravenseat merge 3 $f; done`). Quoted code keeps its segment whole when it has no separator (`npm exec -c "…"`,
 * `node -e "run('ravenseat merge 3 --allow-guard')"`). Checked against those and `eval "ravenseat merge 3 --force"`.
 */
/**
 * pg2 fix round 1 (H2): the split above cut inside quoted code (`node -e "const f='--allow-guard'; …"`) and the token
 * reached the CLI word through text the reading cannot follow (`$f='--allow-guard'; iex ('ravenseat merge 3 ' + $f)`,
 * `F=--allow-guard; node -e "…process.env.F"`, `python -c` with a list, PowerShell `$a` passed to `node -e` as argv).
 * Now the split is quote-aware (SC.segments; a pipe keeps its segments together, `echo --force | xargs …`), and the
 * token-anywhere rule holds whenever the CLI word may sit in code the reading cannot follow: eval / iex /
 * Invoke-Expression or `npx -c` in the line, the CLI word inside a command the reading marked opaque (inline code,
 * xargs, find -exec …), any heredoc (its body may be code or a script run later in the line), or a part the reading is
 * unsure of other than a loop keyword. The CLI word test keeps the R3 word end (`ravenseat-flow.html` is a file name).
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
/**
 * pg2 fix round 2 (owner decision 04.12, fail closed): the segment rule and the word end apply only to a line the
 * reading fully saw (SC.fullyRead). The re-review held the CLI word in a variable (`$c='ravenseat'; & $c merge 3
 * --allow-guard`), in a file (`cat c.txt | sh`, `xargs -a c.txt`) or in text sent to a shell (`echo "$A $B" | sh`,
 * Start-Process cmd); any such line keeps the a23dc05c rule: the CLI word and an override token anywhere in the line.
 */
function overrideUnreadShaped(command, read) {
  const text = String(command ?? '');
  if (!OVERRIDE_TOKEN.test(text)) return false;
  if (!SC.fullyRead(text, read)) return QUEUE_SHAPED_OLD.test(text);
  if (opaqueCodeLine(text, read)) return true;
  if (quoteAwareSegments(text).some((seg) => QUEUE_SHAPED.test(seg) && OVERRIDE_TOKEN.test(seg))) return true;
  return read.commands.some((c) => (callAt(c.t, c.i0)?.args ?? []).some((a) => SC.isBuiltWord(a)));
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
//
// Why (R1 in plans/reports/stops-2026-12-09.md; S1 and S5 hung the queue for hours): the orchestrator writes notes,
// question cards and missions as `ravenseat set X --note "$(cat <<'EOF' … EOF)"`. The reading above sees a built
// argument and a heredoc, so override-unread asked whenever the note only NAMED a flag, and the heredoc reading even
// took a body line such as `ravenseat merge 3 --force` for a real call (override-flag). In bash that word is one argv
// word with exactly the body as its text: data, not code. So a strict POSIX reading (dataWordsLine) finds the words
// whose only expansion is such a `cat` heredoc, inside double quotes, as an argument of a queue call (or the -m of
// `git commit`), and writes the line again with each of them as one plain word: the text itself when it is a plain
// word (so `--by "$(cat … owner …)"` still reads `--by owner`), else TEXT (`--name=TEXT` keeps a literal flag name).
// overrideFinding judges that line, and only when it then has nothing unread; anything else keeps today's reading.
//
// Fail closed, on purpose: no rewrite (today's answer) for anything outside the narrow grammar: an unclosed quote or
// heredoc, a heredoc at the top of the line or into anything but cat, an unquoted delimiter whose body has $ ` or \,
// backticks, $' $" or an unquoted $( ), ( ) { } # * ? [ ], a heredoc word that starts with - (it could be the flag
// itself), an earlier word that is built, `ravenseat heavy` or any word after `--` (they run a command), and a word
// in an assignment or any other command. Lines PowerShell would read another way are left alone: smart quotes,
// `@'`/`@"` here-strings, a backslash before a quote, $ or backtick, and `--%` (PowerShell passes the rest of the line
// on unread, and would run the body lines). With those out, PowerShell cannot parse `<<` at all, so a rewritten line
// only ever runs in bash. Bash 4 and newer read a heredoc inside $( ) whole; for bash 3.2 (macOS /bin/bash) a body
// that could end the $( ) or its quote early is refused (bash3Unsafe). And `cat` is only /bin/cat when nothing else in
// the line can rebind it: every command in the line must be a queue call, `git commit` or an inert pipe tail.

/** A word that needs no quoting and holds nothing the reading treats as built (no $, @, %). */
const DATA_PLAIN = /^[A-Za-z0-9_.:/+,=-]+$/;
/** Quote characters PowerShell reads as quotes and bash does not. */
const SMART_QUOTES = /[‘-‟]/;

/**
 * Whether bash 3.2 (macOS /bin/bash) could end `$( )` or the double quote around it inside this heredoc body. Bash 4
 * and newer read a heredoc in `$( )` whole; 3.2 scans the body for the closing `)` like any other text. Only on
 * darwin, where /bin/bash is 3.2 (owner decision GUARD-ARGV, 10.12, om-b9d2473e26d9: macOS only; other platforms
 * keep the bash 4 reading, so a JSON mission in a heredoc stays data there). Fail closed there
 * (findings-GUARD-ARGV-r1 M1): a double quote or parentheses that do not pair up (counted plainly), and the body read
 * the way 3.2 reads it: a single quote that does not close, a backtick, `$(` `${` `$[`, or parentheses that do not
 * pair up outside single quotes (`'(' )` ends `$( )` there).
 * @param {string} text @param {string} platform
 */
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

/**
 * `$(cat <<'D' … D)` at s[i] (the `$`): { end, value } (end is past the `)`), or null when it is anything else.
 * @param {string} s @param {number} i @param {string} [platform] process.platform by default
 */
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

/**
 * One word for a heredoc text that starts with `-` (a bullet list, `-- note`): -TEXT, which keeps "starts with a dash"
 * and nothing else; null (no rewrite, today's reading) when its first word starts like an override flag.
 */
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
 * The simple commands of a line read the strict POSIX way: [{ words: [{ start, end, value, built, subs, lit }] }],
 * or null when the line is outside the grammar (see above). value: the word's text with known heredocs filled in;
 * built: a part only known at run time; subs: how many known heredocs; lit: the literal text before the first one.
 * A redirection and its file are left out of the words.
 * @param {string} s @param {string} platform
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

/**
 * The line with each heredoc note that is only data written as one plain word, or null when there is none or the
 * strict reading stops (see the section comment). Pure.
 * @param {string} command @param {string} [platform] process.platform by default (darwin: bash 3.2, see bash3Unsafe)
 */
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
    // findings-GUARD-ARGV-r1 H1: `cat` in the heredoc is only /bin/cat when nothing else in the line can rebind it
    // (hash, alias, enable, command, builtin, a PATH assignment, any other program): every command is a queue call,
    // `git commit`, or a literal tail/head/cut/grep behind a pipe. Anything else: no rewrite (today's reading).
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
      // `--note="$(cat …)"`: the flag name is literal text, so it stays as written and only its value is replaced.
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
 * @param {string} command
 * @param {{ ask?: boolean, queueWork?: boolean, boardPort?: number, tipOf?: (id: string) => string|null,
 *   platform?: string, ownerLine?: string|{ text: string, key: string }|(() => string|{ text: string, key: string }|null),
 *   ownerSpend?: (key: string) => boolean }} [o] tipOf: the short tip of a track's branch; platform: process.platform by
 *   default (darwin reads heredoc notes the bash 3.2 way); queueWork: the group is in force (queueWorkOn), read only
 *   when ask is false; ownerLine: the owner's latest chat message (the push guard reads it from the session transcript,
 *   ownerAnswerOptions), read only for an owner call that carries --owner-said; ownerSpend (r2): spends that message,
 *   true only for its first use (spendOwnerLine). Either missing: no call passes as the owner's recorded answer (fail
 *   closed).
 */
function overrideFinding(command, o = {}) {
  if (typeof o.ownerLine === 'function') {
    const memo = { done: false, value: null };
    const read = o.ownerLine;
    o = { ...o, ownerLine: () => ownerLineFrom(read, memo) };
  }
  // r2: one spend per message for the whole call (a line judged twice, GUARD-ARGV, keeps the first answer).
  o = { ...o, spent: new Map() };
  // ASK-OFF: with approvals.ask off (o.ask exactly false) only a GitHub write's --post and a permission grant (PERM-6)
  // still ask (also when the reading cannot see them), like a gh write (lib/pushGuard.js ghWriteFinding, gh1 round 5):
  // a post to GitHub and fewer prompts stay the owner's click. A caller that does not pass ask gets every rule.
  // PERM-12: with queueWork exactly true, the QUEUE_WORK_RULES on a call its allow rules cover ask too.
  // PERM-12B: queueWork is true or queueWorkOn's groups object (groupsOf reads it; anything else is no group).
  if (o.ask === false) o = { ...o, outboundOnly: true, queueWork: groupsOf(o.queueWork) };
  // A heredoc note that is only data (GUARD-ARGV) is judged on its rewritten line. dataWordsLine rewrites only a line
  // whose every command is a queue call, `git commit` or an inert pipe tail, so a line that really defines an alias or
  // a function never gets here; a note that only names one does, and stays data.
  const plain = dataWordsLine(command, o.platform ?? process.platform);
  if (plain != null) {
    const clean = findingOf(plain, o, true);
    if (clean !== UNREAD) return clean;
  }
  // PLF-29 (fail closed): an alias or a shell function, in a line that names the queue CLI and carries an override
  // token anywhere (`alias m='ravenseat merge'; m A-1 --allow-guard`, `m(){ ravenseat "$@"; }; m merge A-1 --force`,
  // or the token inside the body), is the guarded call. The reading does not expand aliases or functions, so the line
  // is judged as one unread queue call.
  if ((!o.outboundOnly || (o.queueWork && QUEUE_WORK_TOKEN.test(command))) && aliasWrapsQueue(command)) {
    // PERM-12D fix round 2: an override line is critical, so an unread one keeps its question (as before).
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

/**
 * PERM-12D fix round 3 (L1): whether the hook keeps a decision it found once the time budget ran out. A deny or an ask
 * stands (each is at least as strict as the time-budget answer); an allow does not, since the checks after the cut-off
 * step never ran, so the hook gives the time-budget answer instead. Pure.
 * @param {string|null|undefined} decision @param {string|null|undefined} budgetOut the step the budget ran out in
 */
function keepsDecisionAfterBudget(decision, budgetOut) {
  return Boolean(decision) && !(budgetOut && decision === 'allow');
}

/**
 * PERM-12D (owner 15.12, 16 time-budget asks in a week): the main session's answer when the push guard ran out of its
 * time budget before it found anything. A line that looks like a push, a deploy, a gh call or an override (the shapes the
 * guard already tests) still asks, as before; any other line is denied with one line to run it again (fail closed, no
 * dialog). Pure.
 * @param {string} command
 * @param {string} budgetText the hook's text about the budget and the step it ran out in
 * @returns {{ decision: 'ask'|'deny', reason: string }}
 */
function timeBudgetAnswer(command, budgetText) {
  const t = String(command ?? '');
  if (CRITICAL_SHAPED.some((f) => f(t))) return { decision: 'ask', reason: budgetText };
  return { decision: 'deny', reason: `Guard timed out, run the same command again. ${budgetText}` };
}

/**
 * The ways a line can define a name that runs other words later in the same line (PLF-29). Matched anywhere, also in
 * quotes: a false match only asks, and only next to the CLI word and an override token.
 */
const WRAPPER_DEFS = [
  /(^|[\s;&|({])(?:alias|set-alias|new-alias|sal|nal)\s/i, // bash alias; PowerShell Set-Alias / New-Alias and their short names
  /(^|[\s;&|({])(?:function|filter|workflow)\s+[^\s;&|]/i, // bash `function m`; PowerShell function / filter / workflow
  /(^|[\s;&|({])[^\s;&|()<>'"`$=]+\s*\(\s*\)/, // POSIX `m()`, `m ()` (any body: { }, ( ), if …)
  /function:/i, // PowerShell's function drive: Set-Item / New-Item function:m, ${function:m} = { … }
];

/** PLF-29: an alias or a shell function definition, in a line that names the queue CLI and has an override token. */
function aliasWrapsQueue(command) {
  const text = String(command ?? '');
  if (!OVERRIDE_TOKEN.test(text)) return false;
  if (!WRAPPER_DEFS.some((re) => re.test(text))) return false;
  return QUEUE_SHAPED_OLD.test(text);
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
    spent = new Map(),
    protectedPaths = [],
  } = {},
  cleanOnly = false,
) {
  const read = SC.commandList(String(command ?? ''));
  const texts = [];
  let rule = null;
  // PERM-12: with ask off, a QUEUE_WORK_RULES override still asks on a call the allow rules of a group in force cover
  // (PERM-12B: queueRead's decide and plan too), unless it is the owner's answer recorded with their chat line, word for
  // word the owner's latest message (r1: ownerLine, read once and only for such a call), and only once per message (r2:
  // the first call that quotes it spends it; a second owner call in this line, or in a later one, asks).
  const groups = groupsOf(queueWork);
  const via = new Set();
  const memo = { done: false, value: null };
  const used = new Set();
  // PERM-12D: the owner calls that passed on the owner line, and whether one of them has no allow rule (LINE_ONLY).
  let passed = 0;
  let lineOnlyPassed = false;
  for (const c of read.commands) {
    const call = callAt(c.t, c.i0);
    const o = call ? overrideOf(call) : null;
    if (!o) continue;
    if (outboundOnly && !ALWAYS_RULES.has(o.rule)) {
      const covering = keptRule(o, call) ? coveringGroup(call.name, groups) : null;
      const group = covering ?? (o.rule === 'override-by-owner' ? answerGroup(call.name, groups) : null);
      if (!group) continue;
      const mayPass = OWNER_ANSWER_COMMANDS.has(String(call.name ?? '')) && (call.args ?? []).some((x) => String(x).startsWith(OWNER_SAID_FLAG));
      const line = mayPass ? ownerLineFrom(ownerLine, memo) : null;
      // PERM-12D: one pass per (owner message, call): the same message passes each distinct owner call once.
      const key = line ? `${line.key}\u0000${callKey(call)}` : null;
      if (line && !used.has(key) && recordedOwnerAnswer(call, o, line.text, protectedPaths) && spendOnce(ownerSpend, key, spent)) {
        used.add(key);
        passed += 1;
        if (!covering) lineOnlyPassed = true;
        continue;
      }
      // A LINE_ONLY call (limit) that did not pass: no guard question; Claude Code's own prompt stands (no allow rule).
      if (!covering) continue;
      via.add(group);
    }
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
  if (!outboundOnly && boardApi(command, boardPort)) {
    rule = rule ?? 'override-board-api';
    texts.push("A call to the board's API, from the main session: the board is the owner's, and it runs every owner action.");
  }
  // eval and Invoke-Expression run text the reading only sees as an argument (`eval "$(echo ravenseat merge ...)"`).
  // `npm exec -c "..."` and `npx --call "..."` do the same with a command string (RUNNER_VALUE_FLAGS skips it).
  const text = String(command ?? '');
  const evals =
    /(^|[\s;&|(])(?:eval|iex|invoke-expression)\b/i.test(text) || /\b(?:npx|pnpx|bunx|exec)\b[^;&|]*\s(?:-c|--call)(?:\s|=)/i.test(text)
      ? ['eval of built text']
      : [];
  // pg3: a queue call with an argument known only at run time (`x=--allow-guard; ravenseat merge 3 $x`, `merge 3
  // $(echo --allow-guard)`) is unread too; overrideUnreadShaped then asks only when the line has an override token.
  const builtArgs = read.commands.some((c) => (callAt(c.t, c.i0)?.args ?? []).some((a) => SC.isBuiltWord(a)))
    ? ['a queue command argument known only at run time']
    : [];
  const unread = [...read.unsure, ...read.commands.map((c) => c.opaque).filter(Boolean), ...evals, ...builtArgs];
  // A rewritten line (GUARD-ARGV) counts only when nothing in it is unread, and, when it still names an override token,
  // only when the reading saw all of it (an alias, a function, `start` …): else the line is judged as written.
  if (cleanOnly && (unread.length || (OVERRIDE_TOKEN.test(text) && !SC.fullyRead(text, read)))) return UNREAD;
  const always = !outboundOnly || /--post\b/i.test(text) || GRANT_TOKEN.test(text);
  if (!texts.length && unread.length && overrideUnreadShaped(command, read) && (always || (groups && QUEUE_WORK_TOKEN.test(text)))) {
    // PERM-12D fix round 2: an override line is critical, so an unread one keeps its question (as before).
    rule = 'override-unread';
    if (!always) via.add(groups.queueWork ? 'queueWork' : 'queueRead');
    texts.push(`A queue command with an override flag that the guard cannot read (${[...new Set(unread)].join('; ')}), from the main session.`);
  }
  // PERM-12D: a line made only of owner calls that passed on the owner's latest chat line, one of them a LINE_ONLY
  // command (limit, which no allow rule covers): the guard's explicit allow, so Claude Code's own prompt does not ask
  // again. Only when the reading saw every part of the line and nothing else is on it.
  // Fix round 3 (H1): only for a bare line (bareOwnerLine): an allow skips Claude Code's own prompt for the whole line.
  if (
    !texts.length &&
    lineOnlyPassed &&
    !cleanOnly &&
    !unread.length &&
    passed === read.commands.length &&
    SC.fullyRead(text, read) &&
    bareOwnerLine(text, passed)
  )
    return {
      decision: 'allow',
      rule: 'owner-line',
      reason: "The owner's latest chat message, quoted word for word in --owner-said, is the owner's answer for this call (approvals.ask off).",
    };
  if (!texts.length) return null;
  for (const group of via) texts.push(queueWorkNote(group));
  return { decision: 'ask', rule, approval: true, reason: `Approval: ${[...new Set(texts)].join(' ')} ${TAIL}` };
}

// ---- The control files -------------------------------------------------------------------------------------------

// Paths compared the way lib/controlFiles.js compares them: lib/pathKey.js (real path, case folded on win32 AND darwin).
const PK = require('./pathKey.js');

/**
 * The approval ask for the main session's Write, Edit or NotebookEdit of a main tree control file, or null. The same
 * set as lib/controlFiles.js, with one difference: the plugin's scripts count only when they live outside the project
 * (an installed plugin). Inside it they are the project's own source code, which the owner edits with the orchestrator.
 * @param {{ filePath: string, mainTree: string, scriptsDir?: string|null, configFile?: string|null, platform?: string }} x
 */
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

/**
 * The project settings files with a PermissionRequest hook whose matcher takes Bash, PowerShell, Write or Edit: such a
 * hook can answer the guards' questions without the owner. For doctor (INFO, never a change).
 * @param {{ file: string, settings: object|null }[]} files
 * @returns {string[]} one text per file, "<file> (matcher <m>)"
 */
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

// OWNER-SAID (owner 10.12.2026, with approvals.ask off): "it is by owner by definition when I accepted a proposal here in
// the chat; we do not need an external audit trail, store my confirming chat line so we can troubleshoot". An owner-marked
// command (--by owner, --set-by owner, --by theBoard) may carry `--owner-said "<the owner's chat line>"`; the CLI takes
// the flag out of its arguments before any command reads them (ownerSaidSplit, so the text is never a positional id),
// hands the line on in RAVENSEAT_OWNER_SAID (a child of `ravenseat apply` sees it too, like RAVENSEAT_CHANGE_GROUP), and
// the change log entry keeps it as owner_said (ownerSaidEntry). Without the flag nothing changes and nothing is refused.
// A record for troubleshooting, not a proof: the CLI never refuses or passes anything on it. One use in the guard
// (PERM-12B, the owner answers once): with approvals.ask off, a resolve, decide, plan or catalog owner call whose line is
// the owner's latest chat message word for word passes the question the queueWork and queueRead allow rules would
// otherwise bring (recordedOwnerAnswer, ownerLineOf), once per message and never for decide --apply or
// --apply-recommended (r2).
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
 * The arguments without `--owner-said`, and the last line given as written (raw), or null. Only a line that is not empty
 * once folded counts. A flag with no value (the end, or the next word is a flag) is dropped and the next word stays.
 */
function splitSaid(argv) {
  const args = [];
  let raw = null;
  const list = Array.isArray(argv) ? argv : [];
  const take = (v) => {
    if (ownerLineKey(v)) raw = String(v);
  };
  for (let i = 0; i < list.length; i += 1) {
    const x = String(list[i]);
    if (x.startsWith(`${OWNER_SAID_FLAG}=`)) {
      take(x.slice(OWNER_SAID_FLAG.length + 1));
      continue;
    }
    if (x !== OWNER_SAID_FLAG) {
      args.push(list[i]);
      continue;
    }
    const next = list[i + 1];
    if (next == null || String(next).startsWith('--')) continue;
    take(next);
    i += 1;
  }
  return { args, raw };
}

/**
 * Takes `--owner-said <line>` and `--owner-said=<line>` out of a command's arguments. The last one given wins. A flag
 * with no value (the end, or the next word is a flag) is dropped and the next word stays an argument.
 * @param {string[]} argv the arguments after the script (process.argv.slice(2))
 * @returns {{ args: string[], said: string|null }}
 */
function ownerSaidSplit(argv) {
  const { args, raw } = splitSaid(argv);
  return { args, said: raw == null ? null : ownerSaidText(raw) };
}

// ---- PERM-12B r1: the owner's latest chat message, from the session transcript --------------------------------------

/** How much of the transcript's end the guard reads for the owner's latest message (a cut start line is skipped). */
const OWNER_LINE_TAIL = 1024 * 1024;

/** The text blocks of a message's content joined with a space (a string is itself); images and tool results add nothing. */
function textBlocks(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((c) => c && c.type === 'text' && typeof c.text === 'string')
    .map((c) => c.text)
    .join(' ');
}

/**
 * The owner's latest chat message in a transcript's JSONL text, or null. An owner message is the rule of
 * lib/clients/claude/ownerPending.js: a `user` row with origin.kind "human" (never a compaction summary or a subagent's
 * sidechain row), or a mid-turn `queued_command` attachment from a human. Fail closed: null when an owner message is
 * still waiting in the input queue (an enqueue no dequeue or remove has taken, that Claude Code did not queue by
 * itself), since the owner then said something newer that the session has not read; null when none is found.
 * Pure: the hook passes the text (ownerLineOfTranscript).
 * @param {string} jsonlText
 * @returns {string|null}
 */
function ownerLineOf(jsonlText) {
  return ownerAnswerOf(jsonlText)?.text ?? null;
}

/**
 * r2: ownerLineOf with the message's name for its one pass: `{ text, key }`, key `uuid:<the row's uuid>`, or `row:<a
 * sha256 of the row as written>` for a row without one; null as ownerLineOf.
 * @param {string} jsonlText
 * @returns {{ text: string, key: string } | null}
 */
function ownerAnswerOf(jsonlText) {
  const E = require('./clients/index.js').clientFor().entries;
  const system = (t) => typeof t === 'string' && (E.isSystemMessage(t) || E.isLoopPrompt(t));
  let last = null;
  let key = null;
  const keyOf = (e, line) => (typeof e.uuid === 'string' && e.uuid ? `uuid:${e.uuid}` : `row:${hashOf(line)}`);
  let waiting = 0;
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
      if (system(e.content)) continue;
      if (e.operation === 'enqueue') waiting += 1;
      else if ((e.operation === 'dequeue' || e.operation === 'remove') && waiting) waiting -= 1;
      continue;
    }
    if (e.type === 'user' && e.origin?.kind === 'human' && e.isCompactSummary !== true) {
      last = textBlocks(e.message?.content);
      key = keyOf(e, line);
      waiting = 0;
    } else if (
      e.type === 'attachment' &&
      e.attachment?.type === 'queued_command' &&
      (e.attachment.origin?.kind === 'human' || e.attachment.humanTurn === true)
    ) {
      last = textBlocks(e.attachment.prompt);
      key = keyOf(e, line);
      if (waiting) waiting -= 1;
    }
  }
  return waiting || last == null ? null : { text: last, key };
}

/**
 * The owner's latest chat message from the session transcript the hook payload names (transcript_path), or null when
 * there is no path, the file cannot be read, or ownerLineOf finds none. Reads only the file's end, through the client
 * adapter (clientFor().transcripts.readTail). Never throws.
 * @param {string|null|undefined} file
 * @returns {string|null}
 */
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
 * r2 (review point 2): records that the owner message `key` gave its one pass. The record is an empty file named by a
 * hash of the key in `<folder>/owner-said-spent/`, made with an exclusive create, so two hook runs at once cannot both
 * spend it. True only for the call that made the file; false when it was there already, for no folder or key, and on any
 * error (fail closed: the question stays). The session's writes there ask (ownerRecordWriteFinding,
 * ownerRecordShellFinding). Never throws.
 * @param {string|null|undefined} folder the data folder (lib/queueConfig.js dataFolder)
 * @param {string} key ownerAnswerOf's key
 */
function spendOwnerLine(folder, key) {
  if (typeof folder !== 'string' || !folder || typeof key !== 'string' || !key) return false;
  try {
    const fs = require('node:fs');
    const dir = require('node:path').join(folder, SPENT_DIR);
    fs.mkdirSync(dir, { recursive: true });
    // An exclusive create of an empty file, never a content write: the record stores no text (lib/sinkRegister.js
    // lists the modules that write agent text; this one writes none).
    fs.closeSync(fs.openSync(require('node:path').join(dir, hashOf(key).slice(0, 40)), 'wx'));
    return true;
  } catch {
    return false; // error-ignored: spent already (EEXIST) or not writable; no pass, the question stays
  }
}

/**
 * r2: the push guard's owner options for overrideFinding, in one spread: ownerLine reads the owner's latest message from
 * the payload's transcript_path (ownerAnswerOfTranscript), ownerSpend spends it in the data folder (spendOwnerLine).
 * @param {string|null|undefined} transcript the hook payload's transcript_path
 * @param {() => string|null} folderOf the data folder, read only when a pass is about to be given
 */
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
      return spendOwnerLine(folder, key);
    },
  };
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
 * r2 (review point 3): the ask for a file tool's write (Write, Edit, NotebookEdit) under the folder that holds the
 * session transcript (transcript_path's folder, ~/.claude/projects/<slug>/, every session's transcript and its subagents'),
 * or under the spent record (spendOwnerLine), or null. Claude Code's memory folder there (memory/) stays free: a path
 * counts as memory only when every form of it (lib/pathKey.js keys: as written, and through links) is below memory/.
 * For every session; the write guard turns it into a deny for a subagent and in dontAsk and bypassPermissions (forMode).
 * @param {{ filePath: string, transcript?: string|null, folderOf?: () => string|null, platform?: string }} x
 * @returns {{ decision: 'ask', rule: 'owner-record-write', approval: true, reason: string } | null}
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
 * PERM-12B r4: a small shell lexer, enough to find what a line writes. Returns the simple commands of the line, each
 * `{ words, targets }`: words are the command and its arguments, targets the redirection targets. A word is
 * `{ text, unread }`: the text without quotes, and unread when part of it is only known at run time ($VAR, ${..},
 * $env:X, %X%, $(...), a backtick, a process substitution). Quotes, $(...) and backticks never split a word;
 * `;`, `|`, `&`, `(`, `)` and a newline end a command; a here-document body is skipped. Bash and PowerShell lines
 * both pass through it (a backslash is a path character). Never throws on any string.
 * @param {string} text
 * @returns {{ words: {text: string, unread: boolean}[], targets: {text: string, unread: boolean}[] }[]}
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
 * PERM-12B r4: whether a shell write's target can reach a record place, or null. `places` are the transcript folder
 * (`t`, every write kind) and the spent record (`s`). A target reaches a place when it is the place or inside it, or
 * when it is a folder above it and the command removes or moves (for the transcript folder any write: a copy over a
 * folder above it can overwrite the transcript). A wildcard target reaches it when its words could match those paths
 * segment by segment. A relative target is read from cwd; without cwd it is matched against the ends of the places'
 * paths (`.queue-data` for a data folder `/work/repo/.queue-data`), and `.` or `..` counts as above every place.
 * @returns {string|null} what it reaches, for the reason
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

/**
 * PERM-12B r4: the targets a simple command writes, each `{ word, kind }` (kind 'remove' or 'write'), or
 * `{ fed: true }` when the command takes its targets from stdin (xargs). Commands that write nothing give none.
 */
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

/**
 * PERM-12B r4 (review M1, M2): the reason a shell line's write cannot be trusted near the owner records, or null.
 * A write target the guard cannot read (a variable, a substitution, a backtick, a brace list, a ~N short name, or
 * names from xargs) always asks; a readable or wildcard target asks when it reaches a record (targetReach). Bash
 * -c, sh -c, cmd /c and powershell -Command strings are read the same way (two levels).
 */
/** The commands that change the folder later commands on the line run in. */
const SHELL_CD = new Set(['cd', 'chdir', 'pushd', 'popd', 'set-location', 'sl', 'push-location', 'pop-location']);
/** A target word the guard cannot read (as shellWriteReach reads a write target). */
const unreadWord = (word) => word.unread || /~\d/.test(word.text) || /^~[^/\\]/.test(word.text) || /\{[^}]*(?:,|\.\.)[^}]*\}/.test(word.text);

/**
 * PERM-12B-W (review M1, the cd gap): what a cd-like command does to the folder of the commands after it, or null when
 * it is no cd. `{ cwd }` is the new folder (in shellPathForm, relative when the start folder is not known); `{ lost:
 * true }` when it cannot be read (a glob, a variable, popd, cd -, a relative step above an unknown start).
 */
function cdMove(cmd, cwd, platform) {
  const words = cmd.words.slice();
  while (words.length && SHELL_LEAD.has(words[0].text.toLowerCase())) words.shift();
  if (!words.length || !SHELL_CD.has(words[0].text.toLowerCase())) return null;
  const name = words[0].text.toLowerCase();
  if (name === 'popd' || name === 'pop-location') return { lost: true };
  const args = words.slice(1).filter((a) => !/^(?:-(?:[LPe@]|path|literalpath|passthru|stackname)|\/d)$/i.test(a.text));
  if (args.length > 1) return { lost: true };
  const a = args[0] ?? { text: '~', unread: false };
  if (a.text === '-' || unreadWord(a) || GLOB.test(a.text)) return { lost: true };
  const form = shellPathForm(a.text.replace(/^~(?=\/|\\|$)/, () => require('node:os').homedir()), platform);
  if (isAbsForm(form)) return { cwd: form };
  const next = cwd ? shellPathForm(`${cwd}/${form}`, platform) : form;
  if (!isAbsForm(next) && next.split('/')[0] === '..') return { lost: true };
  return { cwd: next };
}

function shellWriteReach(text, ctx, depth = 0) {
  // a cd carries into the commands after it on the line; a cd the guard cannot read makes later relative targets unread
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
      const s = t.word.text;
      if (unreadWord(t.word)) {
        return 'from the shell to a target only known when it runs (a variable, a substitution, a brace list or a ~N short name), which the guard cannot read';
      }
      if (lost && !/^~(?=\/|\\|$)/.test(s) && !isAbsForm(shellPathForm(s, here.platform))) {
        return 'from the shell to a relative target after a cd the guard cannot read (a glob, a variable, popd or cd -)';
      }
      const reach = targetReach(s, t.kind, here);
      if (reach) return reach === 't' ? 'the session transcript folder from the shell' : 'the spent owner record, or a folder that holds it, from the shell';
    }
  }
  return null;
}

/**
 * r2 (review point 3): the ask for a shell line that writes the session transcript folder or the spent record, or null.
 * Text-based and wide on purpose (fail closed): the line, without quotes, with \ as / and in lower case, names the place
 * when it holds the transcript folder's name (the project slug), the session id (the transcript's name), `.claude/projects`
 * or `owner-said-spent`; it writes when a redirection's target names it, or when it has a writing command or call and
 * names it anywhere. Claude Code's memory folder gets no exception here (a shell write there is rare).
 * r4 (review M1, M2): then each write is read word by word (shellWriteReach): a write target the guard cannot read
 * (a variable, a substitution, a backtick, a brace list, a ~N short name, names from xargs) asks, and so does a
 * target or wildcard that reaches the transcript folder or the spent record, or a folder above them that the line
 * removes or moves (the data folder itself, scripts/, the repository), read from cwd. Its limit: a path a script or a
 * program builds at run time is not seen (the guards' general limit; plugin/docs/redteam.md RT-41).
 * @param {string} command
 * @param {{ transcript?: string|null, folderOf?: () => string|null, cwd?: string|null, platform?: string }} [x]
 *   transcript: the hook payload's transcript_path; folderOf: the data folder; cwd: the payload's cwd
 * @returns {{ decision: 'ask', rule: 'owner-record-write', approval: true, reason: string } | null}
 */
function ownerRecordShellFinding(command, { transcript = null, folderOf = null, cwd = null, platform = process.platform } = {}) {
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
    structural = shellWriteReach(text, { places, cwd: typeof cwd === 'string' && cwd ? shellPathForm(cwd, platform) : null, platform });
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
  return { decision: 'ask', rule: 'owner-record-write', approval: true, reason: recordReason('the session transcript folder or the spent owner record from the shell') };
}

/**
 * The part a change log entry gets from the owner's chat line: `{ owner_said }` when the change is the owner's (by is
 * owner or theBoard, any case) and a line was given, else nothing. Spread into the entry (lib/logic/edit.js logChange,
 * lib/queuePlan.js logChange).
 * @param {string|null} by who made the change
 * @param {string|undefined} said the line (default: RAVENSEAT_OWNER_SAID, set by the CLI from --owner-said)
 * @returns {{ owner_said?: string }}
 */
function ownerSaidEntry(by, said = typeof process !== 'undefined' ? process.env?.[OWNER_SAID_ENV] : undefined) {
  if (!OWNER_WORDS.has(String(by ?? '').trim().toLowerCase())) return {};
  const t = ownerSaidText(said);
  return t ? { owner_said: t } : {};
}

module.exports = {
  CRITICAL,
  LINE_ONLY,
  timeBudgetAnswer,
  keepsDecisionAfterBudget,
  bareOwnerLine,
  callKey,
  editGrantsProtected,
  OWNER_SAID_FLAG,
  OWNER_SAID_ENV,
  OWNER_SAID_MAX,
  ownerSaidText,
  ownerSaidSplit,
  ownerSaidEntry,
  ownerLineOf,
  ownerLineOfTranscript,
  ownerAnswerOf,
  ownerAnswerOfTranscript,
  SPENT_DIR,
  spendOwnerLine,
  ownerAnswerOptions,
  ownerRecordWriteFinding,
  ownerRecordShellFinding,
  ASK_MODES,
  DENY_MODES,
  setupOf,
  queueWorkOn,
  forMode,
  awayDeny,
  taskIdsOf,
  overrideOf,
  overrideFinding,
  ownerSaidMissing,
  boardApi,
  controlWriteFinding,
  broadMatcher,
  permissionHookFindings,
};
