// =============================================================
// lib/optInChecks.js: the checks a project turns on itself, and how each is offered.
//
// Why: the owner decided (2026-11-15) that every NEW check is off by default, each with its own setting, so an existing
// project sees no new WARN or FAIL after an update. Instead of nagging, each check is offered in three quiet ways, all
// from this one list so they never disagree:
//   - setup prints one TIP line for all the checks that are off, then one line per check (tipLines), once per check
//     (the asked keys are kept in the queue's data folder, setup-tips.json); the setup skill asks the user ONE question
//     for all of them, and the user may pick any or none;
//   - the Checks tab has a card per check (checks-catalog/suggestions/<suggestion>.md, action: setting) whose
//     "Turn on" writes the setting; a card set aside stays set aside. A card that applies in every project is low and
//     rises only through its important_when (owner decision 2026-11-17: off by choice is no advice by itself);
//   - doctor shows one INFO line while the check is off (never WARN or FAIL), naming the setting, but only when a quiet
//     look found an important gap (offShown); otherwise only `doctor --all` shows it. Off is the normal state, so a line
//     about it on every run would be nagging (owner decision 2026-11-17). An important gap shows also when the card is
//     set aside (owner decision 2026-11-18): setting a suggestion aside must not hide a key in a tracked file.
// A check counts as on only when its setting is exactly true: a missing or odd value is off, the default.
// A no to a setup tip sets the Checks card aside (owner decision 2026-11-15): the tip names `ravenseat checks dismiss
// <suggestion>`, the same "Set aside" as on the Checks tab, so the suggestion does not come back there either.
// The backup (lib/backup.js) is in the list too, first and as recommended (owner, 2026-12-27: the queue and the plans can
// be as important as the code): the same one question, the same No. It is no setting: the owner's choice is in
// backup.json, so its entry has its own isOn(facts), its card asks (action: ask) and nothing here can turn it on.
// An entry may have `on` (the command that turns it on, when `settings set` cannot), `offer(facts)` (tip only when it
// holds), `isOn(facts)` (its state is not in the config) and `recommended`.
//
//   OPT_IN                 the checks, in the order setup and doctor name them
//   isOn(config, key, facts)   is the setting true (or the entry's own isOn)?
//   byKey(key), bySuggestion(key)
//   backupFacts(folder)    { backup: on|off|unknown, dismissed: [cards set aside] } from the data folder
//   backupLine({ folder, tasks, plans })   show's one line while the backup is off, at most once in 30 days; it notes the time
//   tipsToGive(config, asked, facts)   the checks setup still has to tip about
//   tipLine(check)         one check as a line (its On and its No)
//   tipLines(checks)       what setup prints: one TIP line, then one tipLine per check; [] for none
//   offShown(check, { gap })   does plain doctor show the off line? (else only --all)
//   offLine(check, gap)    doctor's INFO text while the check is off
//
// Used by: setup.mjs, cli/doctorBaseline.mjs, cli/checks.mjs, cli/view.mjs. Tested in: lib/__tests__/optInChecks.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const { parseJson } = require('./stateFile.js');

/** What setup has asked about (`asked`), and when show last named the backup (`backupShownAt`). */
const TIPS_FILE = 'setup-tips.json';
/** show names the backup for a queue worth one: this many tasks, or one plan, and at most once in this time. */
const BACKUP_TASKS = 10;
const BACKUP_LINE_MS = 30 * 24 * 60 * 60 * 1000;

const OPT_IN = Object.freeze([
  Object.freeze({
    key: 'backup',
    row: 'backup',
    suggestion: 'queue-backup',
    recommended: true,
    title: 'the backup of the queue and the plans',
    tip: 'copy the queue, the plans, the missions and your answers to a private repo of their own or a folder on another disk, by itself every 6 hours, so a lost disk or a new computer does not cost you them; keys are masked',
    on: 'backup on <repo or path>',
    // Off only when it is known to be off: with a file that cannot be read, nothing is offered.
    isOn: (facts) => facts?.backup !== 'off',
  }),
  Object.freeze({
    key: 'secretScan.allowlist',
    row: 'allowlist',
    suggestion: 'allowlist-scan',
    // One setting for both of Claude Code's own config files: the approved commands (lib/allowlistSecrets.js) and the
    // MCP servers in .mcp.json (lib/mcpSecrets.js). Same risk, same patterns, same FAIL/WARN rule, so one tip.
    title: 'keys in the commands Claude Code has approved and in .mcp.json',
    tip: 'look for keys in the commands Claude Code has approved ("Yes, and don\'t ask again" stores the whole command) and in the MCP servers in .mcp.json',
    // Not where another client was set up and Claude Code has no files (setup.mjs setupTips).
    offer: (facts) => facts?.claudeFiles !== false,
  }),
  Object.freeze({
    key: 'gitignoreCheck.enabled',
    row: 'gitignore',
    suggestion: 'gitignore-own-rules',
    title: 'the project\'s own .gitignore',
    tip: 'check that the project\'s own .gitignore, not only your global one, keeps your personal settings and the queue\'s data out of git',
  }),
  Object.freeze({
    key: 'secretScan.atReceive',
    row: null,
    suggestion: 'secret-scan-receive',
    title: 'the secret scan at receive',
    tip: 'scan each track\'s commits for keys at receive, so a merge stops on one before it reaches the base branch',
  }),
  // Broad rules in the tracked .claude/settings.json (lib/broadPermissions.js). Offered only where that file exists.
  Object.freeze({
    key: 'permissionsCheck.enabled',
    row: 'permissions',
    suggestion: 'broad-permissions',
    title: 'broad permissions in the shared .claude/settings.json',
    tip: 'name the broad rules in the shared .claude/settings.json (any shell command, network tools, rm, git push, bypassPermissions)',
    offer: (facts) => facts?.sharedSettings === true,
  }),
  // Probe gates only against a local database (lib/dbGuard.js). Offered only in a project with a database.
  Object.freeze({
    key: 'dbGuard.localOnly',
    row: null,
    suggestion: 'db-shared-guard',
    title: 'the local-only database guard for probe gates',
    tip: 'refuse a database probe gate whose database is not local (localhost, 127.0.0.1, ::1 or a Docker service name)',
    offer: (facts) => facts?.hasDatabase === true,
  }),
  // Guard proposals from the finding log (lib/findingRepeats.js, 0i section 3.9): the counting itself is on and quiet,
  // the proposals ask for the owner's time, so they are opt-in with one tip and one card. No doctor row: being off is
  // the normal state, and an INFO line about it on every doctor run would be the nagging the plan rules out.
  Object.freeze({
    key: 'learning.proposals',
    row: null,
    suggestion: 'learning-proposals',
    title: 'guard proposals from the finding log',
    tip: 'propose a gate task (you approve it) when the same kind of failure keeps coming back in one part of the code, sharing one cap of three proposals with the inspection queue',
  }),
  // The scope drift guards (lib/scopeNotes.js, bolk B7, V6 and V7). Full mode only: a lite task names no files. No doctor
  // row, as for the proposals: off is the normal state. Their cards turn important when the finding log shows scope
  // drift three times in one area within 30 days (important_when: ledger-recent:scope-drift).
  Object.freeze({
    key: 'scopeNotes.driftGap',
    row: null,
    suggestion: 'drift-gap-review',
    title: 'the gap review on large drift',
    tip: 'add the gap reviewer at receive when most of a change lies outside the task\'s files (at least 4 files and over 40 %), at the cost of one reviewer run when it fires',
    offer: (facts) => facts?.lite !== true,
  }),
  Object.freeze({
    key: 'scopeNotes.driftWarn',
    row: null,
    suggestion: 'drift-write-warn',
    title: 'the write warning for drift',
    tip: 'note to a track, while it writes, that a file lies outside its files and reads, once per file and never a denial',
    offer: (facts) => facts?.lite !== true,
  }),
]);

/** The value at a dotted key, or undefined. */
function valueAt(config, key) {
  return key.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), config);
}

const byKey = (key) => OPT_IN.find((c) => c.key === key) ?? null;
const bySuggestion = (key) => OPT_IN.find((c) => c.suggestion === key) ?? null;
const isOn = (config, key, facts) => {
  const own = byKey(key)?.isOn;
  return own ? own(facts) : valueAt(config ?? {}, key) === true;
};

/**
 * The backup's state and the cards set aside, from the data folder, also before init. An unreadable backup.json or
 * queue.json gives `unknown`: the owner may have turned it on, or said no, so nothing is offered.
 */
function backupFacts(folder) {
  const { choice, problem } = require('./backup.js').readChoice(folder);
  const backup = problem ? 'unknown' : choice?.on === true ? 'on' : 'off';
  try {
    const list = parseJson(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8'))?.checksPanel?.dismissed;
    return { backup, dismissed: Array.isArray(list) ? list : [] };
  } catch (e) {
    return { backup: e?.code === 'ENOENT' ? backup : 'unknown', dismissed: [] };
  }
}

/** setup-tips.json as an object; {} when it is missing or damaged. */
function readTips(folder) {
  try {
    const rec = parseJson(fs.readFileSync(path.join(folder, TIPS_FILE), 'utf8'));
    return rec && typeof rec === 'object' && !Array.isArray(rec) ? rec : {};
  } catch {
    return {}; // error-ignored: no record, so nothing was asked or shown
  }
}

/** Changes some fields of setup-tips.json and keeps the rest. Throws when it cannot be written. */
function writeTips(folder, fields) {
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, TIPS_FILE), `${JSON.stringify({ ...readTips(folder), ...fields }, null, 2)}\n`);
}

/**
 * The one line `ravenseat show` prints while the backup is off, or null. Only for a queue with real content, never after
 * a no, and at most once in 30 days: when the time cannot be written, the line is not shown, so it never comes each run.
 */
function backupLine({ folder, tasks = 0, plans = 0, now = Date.now(), cli = 'ravenseat' }) {
  if (tasks < BACKUP_TASKS && plans < 1) return null;
  const c = byKey('backup');
  const facts = backupFacts(folder);
  if (c.isOn(facts) || facts.dismissed.includes(c.suggestion)) return null;
  const last = Date.parse(readTips(folder).backupShownAt ?? '');
  if (Number.isFinite(last) && now - last < BACKUP_LINE_MS) return null;
  try {
    writeTips(folder, { backupShownAt: new Date(now).toISOString() });
  } catch {
    return null; // error-ignored: without the time it would come on every show
  }
  return `BACKUP: the queue and the plans are only on this computer. On: ${onCommand(c, cli)} (it explains first). No: ${cli} checks dismiss ${c.suggestion}`;
}

/**
 * The checks that are off and that setup has not tipped about yet. `asked` is the list of keys already tipped; `facts`
 * what the entries' isOn() and offer() read, and `dismissed`, the cards set aside (a no given on the Checks tab). An
 * entry whose offer does not hold is not tipped, and not recorded.
 */
function tipsToGive(config, asked = [], facts = {}) {
  const done = new Set(Array.isArray(asked) ? asked : []);
  const no = new Set(facts?.dismissed ?? []);
  return OPT_IN.filter((c) => !isOn(config, c.key, facts) && !done.has(c.key) && !no.has(c.suggestion) && (!c.offer || c.offer(facts)));
}

/** The command that turns a check on. */
const onCommand = (c, cli = 'ravenseat') => `${cli} ${c.on ?? `settings set ${c.key} on`}`;

/** One check for setup: what it can do ("would" reads as a plan in the output of an --apply), how to turn it on, and how to say no (which sets the Checks card aside too). */
const tipLine = (c, cli = 'ravenseat') =>
  `${c.key}${c.recommended ? ' (recommended)' : ''}: it can ${c.tip}. On: ${onCommand(c, cli)}. No: ${cli} checks dismiss ${c.suggestion}`;

/**
 * What setup prints: ONE question for all the checks that are off (owner decision 2026-11-17, it asked up to seven
 * times before), as one TIP line and then one line per check. Nothing to tip: no lines.
 */
function tipLines(checks, cli = 'ravenseat') {
  const list = Array.isArray(checks) ? checks : [];
  if (!list.length) return [];
  return [
    `TIP: ${list.length} ${list.length === 1 ? 'thing is' : 'things are'} off. Turn any of them on? Ask once for all (any, all or none); for each one the user says no to, run its No`,
    ...list.map((c) => `- ${tipLine(c, cli)}`),
  ];
}

/**
 * Does plain doctor show the off line of a check? Only for an important gap (the same reason that makes its card high).
 * A card set aside on the Checks tab (or a no in setup, the same dismiss) does not hide it: the card stays aside, but an
 * important gap, such as a key in a tracked file, is shown in doctor all the same (owner decision 2026-11-18). Without
 * a gap the line is shown only by `doctor --all`. `c` is the check, kept so a later rule per check has it.
 */
function offShown(c, { gap = false } = {}) {
  return gap === true;
}

/** Doctor's INFO text while a check is off. `gap`: the check, run quietly, found something (never what). */
function offLine(c, { cli = 'ravenseat', gap = false } = {}) {
  return (
    `off: ${c.title} (${c.key})${gap ? '. It found something to look at' : ''}. ` +
    `On: ${onCommand(c, cli)}, or Turn on on the Checks tab`
  );
}

module.exports = { OPT_IN, TIPS_FILE, isOn, byKey, bySuggestion, backupFacts, backupLine, readTips, writeTips, tipsToGive, tipLine, tipLines, offShown, offLine, onCommand, valueAt };
