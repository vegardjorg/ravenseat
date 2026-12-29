// =============================================================
// settings/guards.js: the rows of File and read guards and Command and secret guards (section 7, the two mixed).
//
// Part of the settings registry (SPLIT-1): lib/settingsRegistry.js puts the area files together, in the order of
// AREAS there, into SETTINGS. A new row goes into the area file of its category, inside the section of that category,
// with its "Friction:" comment, as row(key, category, type, title, explanation, options) from ./rowKit.js; its default
// goes into lib/queueConfig.js STANDARD and its table row into plugin/docs/queue/configuration.md. A `requires` goes into
// ./requires.js. The row's place in this list is its place on the board and in `ravenseat settings`.
//
// Used by: lib/settingsRegistry.js.
// Tested in: lib/__tests__/settingsRegistry.test.ts (coverage, complete rows).
// =============================================================
'use strict';

const { row, BASIC, offWeakens, rankWeakens, listLosesEntries } = require('./rowKit.js');
const { safeTestPrefix } = require('../secretScan.js');

// SAFETY-ALWAYS-ON-1 (owner 14.12): six guards are always on in the code (lib/alwaysOn.js). Their rows stay (doctor, the
// settings view and the weakening rule still name an off value left in a config) but are read only, so the board shows
// no dead switch, and `settings set` refuses them. ALWAYS_ON_TEXT ends the explanation, ALWAYS_ON_CHANGES is what an off
// value does now: nothing.
const ALWAYS_ON_TEXT = ' Always on: the code ignores an off value in queue.config.json, and doctor names it in one INFO line.';
const ALWAYS_ON_CHANGES = 'Nothing: the guard is always on and the value is ignored. Doctor names the key in one INFO line.';

/** The rows of this area, in the order they are shown. */
const ROWS = Object.freeze([
  // ---- 7. Agent guards: File and read guards ('files') and Command and secret guards ('guards'), mixed in this list ----
  row('protectedPaths', 'files', 'list', 'Protected paths',
    'Paths a track may only change when its task owns them: hooks, settings, agents, the queue scripts and test configs. ' +
      'A list replaces the defaults; { "add": [...], "remove": [...] } changes them (the floor is never removed).', {
      weakens: listLosesEntries,
      protects: 'Agents changing hooks, settings and test configs without the task owning those files.',
      whyNot: 'These files run code or give instructions with your rights in the orchestrator session.',
      changes: 'The merge guard no longer stops changes to the paths left out (the floor holds). Doctor will report it.',
    }),
  row('dependencyFiles', 'files', 'choice', 'Dependency files',
    'A task that changes a dependency file it does not own: stop like a protected path, or warn.', {
      choices: ['stop', 'warn'],
      choiceLabels: { stop: 'Stop until you decide', warn: 'Warn only' },
      defaultByMode: { lite: 'warn', full: 'stop' },
      weakens: rankWeakens(['stop', 'warn']),
      protects: 'A track that adds or changes a library without the task owning the dependency file.',
      whyNot: 'A new library runs its install scripts on your machine and becomes part of what you ship.',
      changes: 'Such a change gives a warning, and the merge goes on. Doctor will report it.',
    }),
  row('gitSurface', 'files', 'choice', 'Git hooks and config',
    'Git hooks and git settings that run code (core.hooksPath and similar) are compared with what you accepted. Stop: ' +
    'a change stops receive and merge until you accept it. Warn: only a warning. Off: no check. The default is warn: ' +
    'a normal global git setting (core.editor, a system gitconfig) is a difference too, and a stop on it only cost time; ' +
    'stop brings the hard stop back.', {
      choices: ['stop', 'warn', 'off'],
      choiceLabels: { stop: 'Stop until you decide', warn: 'Warn only', off: 'Off: no check' },
      weakens: rankWeakens(['stop', 'warn', 'off']),
      protects: 'A git hook or git setting added while a track ran, which then runs on your next commit or push.',
      whyNot: 'Hooks and settings like core.hooksPath run code with your rights, outside every other guard.',
      changes: 'A changed hook or setting no longer stops receive, merge and the push check. Doctor will report it.',
    }),
  row('secretScan.enabled', 'guards', 'onoff', 'Secret scan before push',
    'The added lines of a push are scanned for secrets, and a hit asks first, naming the file and line.', {
      weakens: offWeakens,
      protects: 'Pushing a key, token or password that a track wrote into the code.',
      whyNot: 'A pushed secret stays in the remote\'s history and must be rotated, even after the commit is removed.',
      changes: 'Pushes go out without a secret scan. Doctor will report it.',
    }),
  // Friction: none, it never stops work: one line in the mission frame, and a SUSPICIOUS CONTENT line at receive plus a
  // section in the review package. On by default (the owner's decision of 18.11.2026, roadmap 0æ N4): a file a track
  // reads must not be able to speak as the owner. A false hit costs one line; a report can always quote the mark.
  row('injection.ownerMark', 'guards', 'onoff', 'Owner mark on missions',
    'Each mission gets a mark of its own on the owner answers and orchestrator additions in it. Receive flags, as ' +
    'Suspicious content, a report that claims owner approval without that mark. A warning, never a stop. Off: no mark.'),
  // The opt-in checks (lib/optInChecks.js): off by default, so switching one off again never weakens the standard.
  row('secretScan.atReceive', 'guards', 'onoff', 'Secret scan at receive',
    'Off by default. On: receive scans the track\'s own commits for secrets; a hit blocks the merge until a clean receive or merge --allow-secret.', {
      weakens: offWeakens,
      protects: 'A key a track committed being merged into the base branch, where its history keeps it.',
      whyNot: 'Once merged, the key is in the base branch\'s history; the push check only stops it from leaving the machine.',
      changes: 'Receive no longer scans the track\'s commits, and merge does not stop on a key.',
    }),
  // Friction (IN-11): this removes a stop that today needs the owner each time (a token-like value in a test of token
  // handling stopped the merge until `merge --allow-secret`). On by default because the owner chose it; it only lets
  // through values that start with this prefix in test paths, a real provider key behind the prefix still stops, and
  // every pass is logged (a receive line and a `secret-test-fake` time log row). A shorter prefix lets more through.
  row('secretScan.testPrefix', 'guards', 'text', 'Prefix for fake secrets in tests',
    'At receive, a secret hit whose value starts with this prefix in a test path (__tests__/, tests/, test/, fixtures/, ' +
    '*.test.*, *.spec.*) does not stop the merge, unless a real provider key follows the prefix. Each one is named and ' +
    'logged. Empty, or a prefix that is not a letter, two or more letters or digits and - or _ ("e", "fake"): off, every hit stops.', {
      // Unsafe = not a letter, two or more letters or digits and - or _ (safeTestPrefix, the rule receive uses): receive
      // treats such a value as off, so doctor names it rather than letting the owner think it works. The start of a
      // provider token (`ghp_`, `xoxb-`, `glpat-`, `npm_`) is unsafe too (review round 2 L1, the same function).
      weakens: (v) => typeof v === 'string' && v !== '' && !safeTestPrefix(v),
      protects: 'A real key in a test file passing as a fake because a very short prefix matches it by chance.',
      whyNot: 'A short prefix such as "e" or "eyJhb", or one without - or _, matches the start of many real values; receive treats it as off.',
      changes: 'More test-path values pass at receive without the owner seeing them first (each is still logged).',
    }),
  row('secretScan.allowlist', 'guards', 'onoff', 'Keys in approved commands and .mcp.json',
    'Looks for keys (tokens, passwords) in the commands Claude Code has approved (.claude/settings*.json) and in the ' +
    'MCP servers in .mcp.json (env, headers, args, url), also in the agents\' worktrees. Off by default, like every ' +
    'opt-in check; on, doctor does this on each run.', {
      weakens: offWeakens,
      protects: 'A token typed in a command that "Yes, and don\'t ask again" stored in clear text, or pasted into a tracked .mcp.json.',
      whyNot: 'A key in the tracked .claude/settings.json or .mcp.json is in the repo and its history.',
      changes: 'Doctor no longer reads the approved commands or .mcp.json.',
    }),
  row('permissionsCheck.enabled', 'guards', 'onoff', 'Broad permissions check',
    'Off by default. On: doctor names the broad rules in the tracked .claude/settings.json: any shell command, network tools, rm, git push, WebFetch without a domain, and defaultMode bypassPermissions or acceptEdits.', {
      weakens: offWeakens,
      protects: 'A shared rule that lets every session on every clone run any command, send data over the network or push without a question.',
      whyNot: 'A rule in the tracked settings.json applies to everyone who opens the repo and to every agent.',
      changes: 'Doctor no longer reads the shared permissions.',
    }),
  row('dbGuard.localOnly', 'guards', 'onoff', 'Probe gates only against a local database',
    'Off by default. On: a database probe gate (pg_prove, supabase test db, sqlx test) whose database URL or host is not localhost, 127.0.0.1, ::1 or a Docker service name is refused, red with one line.', {
      weakens: offWeakens,
      protects: 'Probes that write and test refusals running against a shared or remote database, for example a DATABASE_URL left on staging.',
      whyNot: 'A probe that does not roll back changes data other people use.',
      changes: 'Probe gates run against whatever database their command or environment names.',
    }),
  row('gitignoreCheck.enabled', 'guards', 'onoff', 'Project .gitignore check',
    'Off by default. On: doctor checks that the project\'s own .gitignore, not only your global one, ignores what Ravenseat keeps local.', {
      weakens: offWeakens,
      protects: 'Your personal settings or the queue\'s data committed from a teammate\'s clone or CI, which has no global gitignore of yours.',
      whyNot: 'What only your global gitignore ignores is one `git add .` from the repo elsewhere.',
      changes: 'Doctor no longer checks the project\'s .gitignore.',
    }),
  row('secretScan.maxBytes', 'guards', 'integer', 'Secret scan size limit (bytes)',
    'A larger diff is scanned whole by gitleaks when it is on PATH; without it the diff is not scanned, and the push asks instead.'),
  row('secretScan.timeoutMs', 'guards', 'integer', 'Secret scan time limit (ms)',
    'The time limit per git or gitleaks call in the secret scan. A scan that does not finish in time makes the push ' +
    'ask you first; it is never let through unchecked.'),
  // Friction: none, it stops nothing and costs no tokens: `ravenseat secrets scan --history` runs only on the owner's
  // command, and reads this many commits (about 2 s for 200 on Ravenseat's own repo). 200 covers months of work in most
  // projects; --all-history reads everything when the owner wants it (roadmap 6b, lib/repoSecretScan.js).
  row('secretScan.historyDepth', 'guards', 'integer', 'Key scan: commits read with --history',
    'How many of the newest commits `ravenseat secrets scan --history` reads for keys that were added and maybe deleted ' +
    'again. --all-history reads every commit. Only on your command; doctor never reads the history.'),
  // Friction: one INFO line in doctor, never WARN or a stop. On (14 days) because a key can land in any commit and the
  // scan is free; 0 turns the reminder off. Findings from the last scan show as WARN whatever this says.
  row('secretScan.rescanDays', 'guards', 'integer', 'Key scan reminder (days)',
    'Doctor suggests `ravenseat secrets scan --history` when it has never run, or when the last scan is older than this ' +
    'many days. 0 = no reminder. Doctor never runs the scan itself.'),
  row('deployCommands', 'guards', 'list', 'Deploy commands',
    'The push guard asks before any command that starts with one of these. Empty = off.',
    { ...BASIC, protects: 'An agent that starts a deploy without asking you first.' }),
  row('claudeFingerprint', 'files', 'onoff', 'Claude setup fingerprint',
    'Receive warns when your own Claude setup (~/.claude) changed while a track ran. Only hashes are stored.', {
      weakens: offWeakens,
      protects: 'A track changing your own Claude settings, agents, skills or hooks outside the repository.',
      whyNot: 'Git does not see ~/.claude, so a change there would go unnoticed and apply to every later session.',
      changes: 'Receive no longer compares your Claude setup before and after a track. Doctor will report it.',
    }),
  // Friction: a track works in its own worktree and never needs the main tree's control files, so the guard only
  // stops what was never meant to happen; the shell reading can stop a copy out of a control file (cp <main>/... .),
  // which the denial explains. The fingerprint costs a few milliseconds at fill and receive and only warns. On by
  // default by the owner's decision of 16.11.2026 (plans/ekstern-saas-vurdering-2026-11-15.md, bolk 1).
  row('controlFiles.guard', 'files', 'onoff', 'Control file write guard',
    'Queue agents may not write the main tree\'s queue.config.json, .claude/, CLAUDE*.md, .git/hooks/, .git/config or ' +
    'the plugin\'s scripts, with the file tools or the shell. Their own worktree copies stay free; the main session is not affected.' +
    ALWAYS_ON_TEXT, {
      ...BASIC,
      edit: 'read',
      weakens: offWeakens,
      protects: 'A track switching off a guard, adding a hook or rewriting the instructions by writing the main tree\'s control files directly.',
      whyNot: 'Every override flag is denied to the agents, but a direct write to these files gets around all of them.',
      changes: ALWAYS_ON_CHANGES,
    }),
  // Friction: the deny stops a direct Write or Edit of the queue's state files that the agent should make through the
  // CLI; it costs nothing when the agent follows the mission. On by default (today's behavior); off is a weakened guard.
  // It never opens queue.config.json or the other control files to the agents (controlFiles.guard stays separate).
  row('guards.stateFiles', 'files', 'onoff', 'State file write guard',
    'Queue agents may not write the queue\'s state files (queue.json, gate-evidence.json, base-health.json, the owner log ' +
    'and the catalog records) with Write or Edit; they change them through the ravenseat commands.' + ALWAYS_ON_TEXT, {
      edit: 'read',
      weakens: offWeakens,
      protects: 'A track forging gate evidence, a queue status or the owner log by writing the file directly.',
      whyNot: 'Push-check, receive and merge trust these files; a direct write would make a red gate look green.',
      changes: ALWAYS_ON_CHANGES,
    }),
  row('controlFiles.fingerprint', 'files', 'onoff', 'Control file fingerprint',
    'Fill and start record a short hash of each main tree control file; receive warns (CONTROL FILES CHANGED) about a ' +
    'change that no commit explains. The task stores only hashes; the data folder keeps copies of the gitignored files that hold no secret.' + ALWAYS_ON_TEXT, {
      edit: 'read',
      weakens: offWeakens,
      protects: 'A change to the main tree\'s control files while a track ran that the write guard did not see (a script the agent ran).',
      whyNot: 'Ignored files such as .claude/settings.local.json and .git/config never show in git, so a change there goes unnoticed.',
      changes: ALWAYS_ON_CHANGES,
    }),
  // Friction: none, it only appends a row when a guard has already decided. On by default by the owner's decision of
  // 16.11.2026 (bolk 6, measurement only): the overrides are measured for two weeks before approval with presence.
  // A log, not a guard, but it keeps weakens until that measuring is over (owner decision 2026-11-17).
  row('guardLog.enabled', 'guards', 'onoff', 'Guard decision log',
    'Every deny and ask from the push, write and read guard is one row in the time log: guard, rule, agent type, task ' +
    'and time, never the command. Doctor and the board count them per track.', {
      weakens: offWeakens,
      protects: 'Seeing afterwards how often the guards stopped or asked an agent, and which track kept trying.',
      whyNot: 'Without the rows a track that hits a guard again and again leaves no trace, and the overrides cannot be measured.',
      changes: 'The guards still decide, but their decisions are no longer logged. Doctor will report it.',
    }),
  // Friction: none at "log" (the default): the read goes on and one row lands in the time log. "block" can stop work
  // (a track that needs a value to debug a connection), so it is a choice, never the default (roadmap 1c SEC-T).
  row('guards.secretReads', 'guards', 'choice', 'Agents reading secrets',
    'A guarded agent that prints secrets in a shell command (cat, type, Get-Content, head, tail or less of a .env file or ' +
    'a .pem/.key file, printenv, env or set with no arguments, Get-ChildItem env:): log (allowed, one row in the time ' +
    'log, shown on the Checks tab), block (denied, the agent is told to reference the variable instead, for example ' +
    'psql "$DATABASE_URL"), or off. The value would also land in the transcript (~/.claude/projects).', {
      choices: ['block', 'log', 'off'],
      choiceLabels: { block: 'Block the read', log: 'Allow it and log it', off: 'Off: allow, no log' },
      weakens: rankWeakens(['block', 'log', 'off']),
      protects: 'A key printed into an agent\'s transcript without anyone seeing that it happened.',
      whyNot: 'Off leaves no trace when an agent prints a .env file or the environment into its transcript.',
      changes: 'Agents can print secrets into their transcripts and nothing is logged.',
    }),
  // Friction: low. It stops work only when the push or write guard itself is broken (node missing, a crash before its
  // own catch, the 10 s timeout): Bash, PowerShell, Monitor, Write, Edit and NotebookEdit are then refused until it is
  // fixed. Default allow (SEC-EASE-3, owner 17.12): forced pushes, branch deletes and --mirror stay denied by the push
  // guard's fallback and the permission deny rules, so block only stopped harmless calls (lib/hookFailure.js).
  row('guards.onHookFailure', 'guards', 'choice', 'When a guard itself fails',
    'What Claude Code does when the push guard or the write guard process fails (cannot start, crashes, times out, ' +
    'prints invalid output): block refuses the call ("onFailure": "block" on those two hooks), allow lets it run. ' +
    'The guards\' own decisions are unchanged. A vendored install gets the value from setup; the plugin\'s ' +
    'hooks/hooks.json always blocks. The read guard always blocks when it fails, whatever this says (a private file must ' +
    'not reach an agent); the measurement hooks never block on failure.', {
      level: 'advanced',
      choices: ['block', 'allow'],
      choiceLabels: { block: 'Refuse the call', allow: 'Let the call run unchecked' },
      weakens: rankWeakens(['block', 'allow']),
      protects: 'A push or protected write getting through when the guard itself fails.',
      whyNot: 'With allow, a guard that crashes or does not start lets every push and protected write through unchecked.',
      changes: 'A call the push or write guard could not check runs anyway. Doctor will report it.',
    }),
  // Friction: a queue agent that runs a program through a variable (`"$NODE" x.js`, PowerShell `& $exe`) is denied and
  // must write the program by name. Default 'agents' by the owner's decision of 02.12.2026 (exception to "can stop work =
  // off"): an agent rewrites the line at once, and the main session is never asked. 'all' also asks the main session.
  // With 'off', a hidden program is still stopped when the line has a push word in it (lib/pushGuard.js, unread-push).
  row('guards.unreadCommand', 'guards', 'choice', 'Commands with a hidden program',
    'A shell line whose program is only known at run time (a variable or $( ) as the command word, for example ' +
    '$x$y built from pieces) and has no push word left: agents (denied for queue agents, the main session runs it), ' +
    'all (also a question in the main session), or off (such a line runs; only one with the word push in it is ' +
    'stopped).', {
      level: 'advanced',
      choices: ['all', 'agents', 'off'],
      choiceLabels: { all: 'Ask everywhere, also the main session', agents: 'Deny for agents only', off: 'Off: let it run' },
      // The old on/off form counts too: false is off and weakens; true is all.
      weakens: (v, std) => rankWeakens(['all', 'agents', 'off'])(require('../shellCommands.js').unreadMode(v), std),
      protects: 'A push written in pieces ($x$y $p$q) that the push guard cannot read.',
      whyNot: 'Off leaves a push built from pieces in variables unread; the other guards still read every plain push.',
      changes: 'Lines with a hidden program and no push word run unchecked again.',
    }),
  // Friction: none added (FL-9). It only adds one line to a guard question that already happens, once per pattern per
  // session, and costs no tokens; the guard still asks and nothing is allowed by it. So it is on, at 3.
  row('guards.askRepeatHint', 'guards', 'number', 'Hint when a guard asks the same again',
    'When the push or write guard asks the same kind of question (the guard, the rule and the command shape) for the ' +
    'Nth time in one session, the question gets one extra line: what repeated, how often, and the smallest fix (the ' +
    "guard's own setting when the step is expected, or \"queue a fix\" for a false alarm; an allow rule in settings " +
    "never stops a guard's question). Once per pattern per session. 0 = off.", {
      protects: 'The same question asked again and again in one session until you stop reading it.',
    }),
  // DIALOG-SHAPE-2 (owner 16.12: "Hidden option + offer if sensitive"). Friction: a command in a dialog-prone shape (a
  // substitution, a heredoc, a script that writes files, a hand worktree removal, a hand process kill, in an agent
  // only taskkill and Stop-Process, a redirect into a file) is denied with the way around instead of waiting in a permission dialog. Internal,
  // not in CORE; every deny names this key. No weakens: off only brings Claude Code's own dialog back, no check is lost.
  // The env QUEUE_PROMPT_SHAPE=off still turns the whole hook off. Shown under File and read guards (it also stops
  // file writes by redirect; Command and secret guards is at its cap of 25 rows, Permission prompts holds its seven).
  row('guards.promptShape', 'files', 'onoff', 'Deny dialog-prone command shapes',
    'On (default): a shell command whose shape makes Claude Code open a permission dialog (command substitution, a ' +
    'heredoc, a script that writes files, a redirect into a file, a hand worktree removal, a hand process kill ' +
    '(for an agent only taskkill and Stop-Process)) is denied at once with the way around, so unattended work does not wait for your click. Off: these ' +
    'commands go to Claude Code\'s dialog as before.', {
      protects: 'Unattended work standing still in a permission dialog until you come back to answer it.',
    }),
  // Friction: a false hit replaces harmless text with [REDACTED:env-value] in a stored log; values under 6 characters
  // and plain ones (true, localhost, numbers) are skipped to keep that rare. It stops nothing, so it is on (SP-1).
  row('redact.envValues', 'guards', 'onoff', 'Redact the project\'s own .env values',
    'Everything Ravenseat stores from transcripts and commands (gate and done tails, the review package, the SILENT ' +
    'snapshot, the time log\'s remark) also loses the exact values in the main tree\'s .env files (.env, .env.local, ' +
    '.env.*; never .env.example), held in memory only. Catches a short password no pattern knows.', {
      weakens: offWeakens,
      protects: 'A database password or short token from your .env printed in a gate log or a transcript and stored by Ravenseat.',
      whyNot: 'The pattern redaction misses values without a known format or shorter than 16 characters.',
      changes: 'Only the patterns redact stored text; your own .env values can be stored in clear text.',
    }),
  // Friction: off by default (ASK-OFF, owner decision 10.12.2026, om-ea7fa0959be1: "default av", the owner's yes in the
  // chat is the owner's word; it was on since 16.11, bolk 3, and gave three dialogs in five minutes). On: one click per
  // override from the main session (lib/approvalAsk.js). Turning it on strengthens and never asks; turning it off from on
  // asks for --i-understand (lib/settingsView.js needsConfirm), and the default off is never listed as weakened. The
  // queue's agents are denied every override whatever this says.
  row('approvals.ask', 'guards', 'onoff', 'Ask before the main session overrides',
    'Off by default. On: Claude Code asks you before the main session merges with --allow-* or --force*, passes ' +
    '--i-understand or --by owner, accepts the git surface, an owner row or a helper, calls the board\'s API or writes a ' +
    'control file directly; in dontAsk and bypassPermissions it is denied instead (run the command yourself in your ' +
    'terminal). Either way the queue\'s agents are denied all of these, the main session\'s own GitHub writes (gh, and ' +
    'the --post of issues report, pr and release-notes) ask, and an owner-mode push asks. Off, your ' +
    'yes in the chat is your word: add --owner-said "<your chat line>" to a --by owner command and the change log ' +
    'keeps the line that confirmed it, for troubleshooting later; without it nothing is refused.', {
      weakens: offWeakens,
      protects: 'The model passing an override or acting as you because a report, a document or a compacted session said you agreed.',
      whyNot: 'You turned it on so that an override from the main session waits for your click; off, the CLI only sees the flag and cannot tell the model\'s from yours.',
      changes: 'Back to the default: the main session passes overrides and writes the control files without a question. The queue\'s agents stay denied, and GitHub writes (gh, --post) and an owner-mode push still ask.',
    }),
  // GRANT-DIALOG-OPT-1 (owner 16.12, FR-94: a chat yes to a protected-file grant was asked again in a dialog). Friction:
  // on (the default until SEC-EASE-1; off since owner 17.12) costs one dialog per protected-file grant; the dialog names this key. Off lets
  // such a grant pass on the owner's chat line like any other owner call, so it weakens a guard and asks to turn off.
  // Category push (as approvals.ownerLine), since the guards group is at its cap of 25 rows (settingsRegistry.test.ts).
  row('approvals.protectedGrantDialog', 'push', 'choice', 'Dialog on protected-file grants',
    'off (default, owner 17.12): a --by owner grant of a protected file (edit --add-files, --files or --json, add --file, ' +
    'resolve of a file-grant question) passes on your chat line like any other owner call. on: such a grant asks in ' +
    'Claude Code\'s dialog even when --owner-said quotes your latest chat line, and the dialog names this setting. add --file (its task file is read at run time), ' +
    'a folder, a glob, a path that is not plain, a file list known only at run time, a bulk decide, an ask-<n> line ' +
    'and the critical steps (push, deploy, migration) still ask.', {
      level: 'advanced',
      choices: ['on', 'off'],
      choiceLabels: { on: 'Ask in a dialog', off: 'Pass on your chat line' },
      weakens: rankWeakens(['on', 'off']),
      protects: 'A model granting itself a hook, a setting or a guard file on a chat line it quoted or misread.',
      whyNot: 'A protected file runs code or gives instructions with your rights; the dialog is the last check that the yes was yours.',
      changes: 'A protected-file grant with --owner-said equal to your latest chat line runs without a dialog. Doctor will report it.',
    }),
  row('approvals.ownerLine', 'push', 'choice', 'Owner calls with a stale owner line', 'log: a --by owner call whose --owner-said is not your newest chat line, does not name the ids it acts on, or quotes a line over 30 minutes old runs, and one note line records it. strict: the same, except that a line over 30 minutes old is refused with text. ask: such a call opens Claude Code\'s dialog as before.', { choices: ['log', 'strict', 'ask'], protects: 'Unattended work standing still in a permission dialog because a call quoted an old or used owner line.' }),
  row('approvals.assent', 'push', 'choice', 'Short owner yes', 'loose (default): a short yes (yes, as recommended, yes to both, as recommended on 2 questions) approves the ids named in the question part of the last message, for 30 minutes while newer messages do not name those ids or say no or wait. rigid: the yes covers a call only when the whole last message named exactly its ids.', { choices: ['loose', 'rigid'], protects: 'Owner calls on ids the owner did not just approve; protected grants, bulk decides and pushes still ask in both modes.' }),
  // NO-DIALOG-1 (owner 17.12: a dialog stops the whole session; ask in the chat and wait). lib/noDialog.js held().
  row('approvals.dialog', 'push', 'choice', 'Guard questions as dialogs', 'off (default, owner 17.12): no guard opens Claude Code\'s permission dialog; a step that would ask is refused with one line naming the owner question to put in the chat, and the orchestrator asks there and waits (your approvals.overrideWord as the answer lets that step through once). on: those steps open the dialog as before. Hard denials stay denials either way.', { choices: ['off', 'on'], protects: 'A whole session standing still on a dialog on the owner\'s phone, while the same question can be asked in the chat.' }),
  // The word lets one held step through (lib/ownerOverride.js), so only the board changes it (cli/settings.mjs refuses); no weakens, since no word is weaker than another.
  row('approvals.overrideWord', 'push', 'text', 'Override word', 'Answer with this word and the newest held step goes through, once, within 30 minutes. It is no secret: it stops mistakes and text from elsewhere, and only your own message counts. One word of 3 to 30 letters or digits, not an everyday answer such as yes or push. none turns it off. Default: override.', { protects: 'A guard standing in the way after you have said yes, and a step running on a yes you did not give.' }),
  // Friction: none at home (ask, the default, is today's dialog). Away (queue, or night inside limits.nightWindow, or
  // `ravenseat away on`) no guard asks: the line is denied and queued as owner question ask-<n>, so the owner's own
  // overrides wait until the morning round (`ravenseat away apply --by owner`). Nothing runs without the owner's answer,
  // so no value weakens a guard (lib/awayMode.js, AUTO-2).
  row('approvals.mode', 'push', 'choice', 'When you are away',
    'ask: every guard question in the main session is Claude Code\'s dialog (as before). queue: no dialog ever; the ' +
    'guard denies the line and queues it as an owner question ask-<n> with the exact command, and the orchestrator ' +
    'works on with everything else. night: queue inside the night window (limits.nightWindow), ask outside it. ' +
    '`ravenseat away on|off` switches queue on and off by hand whatever this says. You answer the questions in ' +
    '/ravenseat:decide or on the board, and `ravenseat away apply --by owner` runs the approved lines once.', {
      choices: ['ask', 'night', 'queue'],
      choiceLabels: { ask: 'Ask in a dialog', night: 'Queue at night', queue: 'Always queue' },
    }),
  // Q-U2 (owner 12.12). Friction: on, the user's own subagents (Explore, general-purpose, custom) get the queue agents'
  // push, network and write denials, which broke ordinary work in projects that only use the queue on the side. Off by
  // default: the queue's own agent types (track, track-d, reviewers, triage, ask, researcher) are always guarded, and
  // other subagents work under the main session's rules (a push asks). On is the stricter value; off weakens nothing.
  row('agentGuard.enabled', 'guards', 'onoff', 'Guard every agent type',
    'On: the push, network, queue command and state file guards apply to every subagent, also general-purpose, Explore ' +
    'and your own. Off (default): only the queue\'s own agent types, which are always guarded; your own subagents get ' +
    'the main session\'s rules.', {
      ...BASIC,
      weakens: offWeakens,
      protects: 'An agent the queue did not define (a builtin or your own subagent) pushing, fetching from the network or ' +
        'writing the queue\'s state files.',
      whyNot: 'Any subagent can read text that tells it to push or send something out; the guards are what stop it.',
      changes: 'Agent types outside the queue\'s own get no push, network or write guard.',
    }),
  row('agentGuard.except', 'guards', 'list', 'Agent types not guarded',
    'Agent types the guards leave out, without case and with or without a plugin prefix. The queue\'s own types stay guarded.', {
      weakens: (v) => Array.isArray(v) && v.some((x) => typeof x === 'string' && x.trim() !== ''),
      protects: 'The agent types named here pushing, fetching from the network or writing the queue\'s state files.',
      whyNot: 'A named type runs with the main session\'s rules: it can push and reach the network whatever it was told.',
      changes: 'The named agent types get no push, network or write guard. Doctor will list each one.',
    }),
  // Friction: each queue agent rule of the push guard denies a call (a push, a git alias or non-builtin, a queue command
  // outside the allow-list, a migration run, an unread or push-shaped line, a touch of the gate evidence) that the agent
  // must rewrite or report. Default on: these are what keep a track from pushing or acting as the orchestrator. Off
  // lifts them (lib/agentGuard.js queueRulesOn); the network and control file guards and the denial of config writers,
  // overrides and --by owner stay, so an agent still cannot turn a guard off itself.
  row('agentGuard.queueRules', 'guards', 'onoff', 'Queue agent rules',
    'Queue agents never push, use no git aliases, run only the allowed queue commands, never run a migration and never ' +
    'touch the gate evidence. Off: they get the main session\'s push rules instead.', {
      weakens: offWeakens,
      protects: 'A track pushing, merging or approving its own work, or running a migration, because a text told it to.',
      whyNot: 'Off, any queue agent can push the base branch and run every queue command except the settings writers.',
      changes: 'Queue agents are judged like the main session for pushes and queue commands. Doctor will report it.',
    }),
  // Friction: a guarded agent's curl, wget, iwr, gh write, pipe into a shell and npx with a package not in package.json
  // or node_modules/.bin are denied; the agent must use a listed tool or report the need (npx was a question until tc1,
  // owner 05.12: a question stalled a track until someone answered). Default deny: no queue agent needs the network, and a
  // fetched script is the usual way an injected text acts. ask makes each a question, off lifts the network guard
  // (lib/pushGuard.js); the node_modules write stays denied, it is not a network call.
  row('guards.agentNetwork', 'guards', 'choice', 'Agents and the network',
    'Guarded agents\' network calls (curl, wget, Invoke-WebRequest, gh writes, a pipe into a shell, npx of an unknown ' +
    'package): deny, ask (a question each time), or off (they run).', {
      choices: ['deny', 'ask', 'off'],
      choiceLabels: { deny: 'Deny', ask: 'Ask me first', off: 'Off: allow' },
      weakens: rankWeakens(['deny', 'ask', 'off']),
      protects: 'An agent fetching and running a script, or sending your code or keys out, because a text told it to.',
      whyNot: 'An agent reads text from issues, docs and web pages; a network call is how such a text acts or leaks.',
      changes: 'Ask: each call waits for your yes. Off: agents reach the network freely. Doctor will report it.',
    }),
  // tc1. Friction: none added; it lifts the npx-unknown deny for the names listed. Default []: every package an agent
  // fetches is one you chose. Names are checked (npm name characters only); a bad one is ignored and doctor names it.
  // In 'files' next to dependencyFiles: Command and secret guards is at its cap of 25 rows (settingsRegistry.test.ts).
  row('guards.agentPackages', 'files', 'list', 'Packages agents may run with npx',
    'npm package names a guarded agent may run with npx although the project does not have them (not in package.json ' +
    'or node_modules/.bin), e.g. ["cowsay"]. Only npm name characters (a-z 0-9 @ / . _ -). The list only lifts the npx ' +
    'deny; an install stays denied.', {
      weakens: (v) => Array.isArray(v) && v.length > 0,
      protects: 'An agent fetching and running a package from the registry that no one in the project chose.',
      whyNot: 'npx downloads the package and runs its code with your rights; a listed name runs whatever its latest version is.',
      changes: 'Agents can download and run the listed packages with npx. Doctor will report the list.',
    }),
  row('agentPushBlock.enabled', 'guards', 'onoff', 'Git push block in track worktrees',
    'A git pre-push hook stops a push from a track\'s worktree, also one the text guard never saw (a script the agent ran). ' +
    'It runs in front of any pre-push hook you have; your own pushes from the main checkout are not affected.' + ALWAYS_ON_TEXT, {
      edit: 'read',
      weakens: offWeakens,
      protects: 'A track pushing through git itself, from a script or a command form the push guard cannot read.',
      whyNot: 'The push guard reads command text; a push started by a script or a tool runs past it unseen.',
      changes: ALWAYS_ON_CHANGES,
    }),
  row('ownership.sharedPatchCollides', 'files', 'onoff', 'Shared edits wait for files another task owns',
    'A path in a task\'s shared_patch collides with another active task\'s owned_files: the second task waits to start, ' +
    'and a merge that patches a file another active task owns stops. Off: shared_patch is compared only with shared_patch.', {
      fullWhy: 'shared_patch is a field of the full task format',
      weakens: offWeakens,
      protects: 'Two tasks changing the same file at once because one lists it in shared_patch and the other owns it.',
      whyNot: 'The owner builds on the file while the other task patches it, and the merge goes in under it with no stop.',
      changes: 'Both tasks can start, and the merge no longer stops on a shared_patch path another active task owns. ' +
        'Doctor will report it.',
    }),
  // Friction: a denial costs the agent a Grep round and an excerpt read instead of one whole Read, and the floor (the
  // auto-loaded files) and the limits can otherwise only be raised. On by default (today's behavior): it saves context.
  // Off lets every read through; privatePaths read:false is a separate rule and stays on.
  row('readGuard.enabled', 'files', 'onoff', 'Read guard',
    'Track and review agents may not read auto-loaded files again, or large and long files whole. Off: no read denial ' +
    'and no read hint; private paths closed with "read": false stay closed.',
    { protects: 'One agent filling its context with a file it already has or a file read whole.' }),
  // Friction: a protected path the task does not own stops the merge (exit 4) until --allow-guard per merge. Stop by
  // default (hooks, settings and test configs run code or switch checks off). Always on since SAFETY-ALWAYS-ON-1: warn
  // is ignored by merge-track.mjs and the batch plan; only mergeGuard.warnOnly (test folders) still warns.
  row('mergeGuard.mode', 'files', 'choice', 'Merge stops on protected paths',
    'A merge that changes a protected path the task does not own stops when the path can run code or steer agents (exit 4; ' +
    '--allow-guard goes past it once, logged); other protected paths, such as test configs, give a warning.' +
    ALWAYS_ON_TEXT, {
      edit: 'read',
      choices: ['stop', 'warn'],
      choiceLabels: { stop: 'Stop until you decide', warn: 'Warn only' },
      weakens: rankWeakens(['stop', 'warn']),
      protects: 'A track changing hooks, settings, agents or test configs that its task does not own.',
      whyNot: 'These files run code with your rights or switch checks off, and a warning is easy to miss.',
      changes: ALWAYS_ON_CHANGES,
    }),
  // Friction: a merge that changes a file another active task owns stops (exit 4) until --allow-guard per merge
  // (merge-track.mjs; ownership.sharedPatchCollides only decides what shared_patch covers). Stop by default: that task
  // builds on the file now. Warn merges with a WARNING block; receive still names the files (OWNERSHIP line).
  row('ownership.foreignStop', 'push', 'choice', 'Merge stops on files another task owns',
    'A merge that changes a file another active task (running, in review or picked) owns: stop (exit 4; --allow-guard ' +
    'goes past it once, logged) or warn (a WARNING block in the merge output, and the merge goes on).', {
      choices: ['stop', 'warn'],
      choiceLabels: { stop: 'Stop until you decide', warn: 'Warn only' },
      weakens: rankWeakens(['stop', 'warn']),
      protects: 'A merge changing a file under a task that is building on it right now.',
      whyNot: 'The other task then works on a file that changed under it, and its own merge may undo this change.',
      changes: 'Such a change is merged with only a warning. Doctor will report it.',
    }),
  row('readGuard.agentTypes', 'files', 'list', 'More guarded agent types',
    'More agent types the read guard applies to (tracks and reviewers are always included).'),
  row('readGuard.autoLoaded', 'files', 'list', 'Auto-loaded files',
    'Files Claude Code loads itself, which must never be read again with Read.'),
  row('readGuard.largeFiles', 'files', 'list', 'Large files', 'Patterns for files that must always be read in excerpts.'),
  row('readGuard.maxLines', 'files', 'integer', 'Read warning (lines)',
    'A read of more lines than this gets a warning (300 by default); the stop comes at readGuard.blockLines.'),
  row('readGuard.blockLines', 'files', 'integer', 'Read stop (lines)',
    'A read of more lines than this is stopped (2000 by default), so one large file cannot fill an agent\'s context.',
    { protects: 'One large file read whole that fills an agent\'s context.' }),
  // Friction: none, it stops nothing and only adds up to about 60 lines to a denial that happens anyway; the scan reads
  // at most 1 MiB for at most 200 ms and fails open to the old text. On by default by the owner's decision of 16.11.2026
  // (roadmap 0y Y1, plans/projectarchitect-vurdering-2026-11-16.md): it saves the agent a Grep round per denial.
  row('readGuard.outline', 'files', 'onoff', 'Outline in the read denial',
    'A denied whole-file Read of a large file also lists the file\'s headings and top-level declarations with their line ' +
    'numbers (Markdown, JS/TS, SQL; at most 60), so the agent can read with offset and limit straight away. Off: the ' +
    'denial text without it.'),
  // Friction: none, it turns a denial into a shorter read; a Read with offset or limit is never touched. On by default
  // (CTX-READ-LIMIT-1, lib/readTrim.js).
  row('readGuard.trim', 'files', 'onoff', 'Trim long reads',
    'A whole-file Read of a lockfile, a log, the queue\'s own data, a saved tool output or a file over the read stop ' +
    'returns only its first lines (the last lines for a log) with a note, instead of being stopped. Off: such a read is ' +
    'stopped as before.'),
  row('readGuard.trimLines', 'files', 'integer', 'Trimmed read (lines)',
    'How many lines a trimmed read returns (400 by default).'),
  row('readGuard.trimPatterns', 'files', 'list', 'More files to trim',
    'More file patterns, relative to the project root, that count as noise and are read trimmed from the top.'),
  // Friction: none, it stops nothing and only adds up to 50 lines to the mission; it fails open to the mission without
  // it. On by default (CTX-SYMBOL-MAP-1): it spares the track a Grep round to find where to read in its own files.
  row('mission.outline', 'files', 'onoff', 'Outline of owned files in the mission',
    'The mission lists the headings and top-level declarations, with line numbers, of the task\'s owned files over 150 ' +
    'lines (at most 50 lines in all), so the track can read with offset and limit straight away. Off: no such section.'),
  row('reads.mode', 'files', 'choice', 'Read ownership',
    'A task that reads a file an active task changes: wait until it is done, or start and name the overlap.',
    {
      choices: ['wait', 'warn'],
      fullWhy: 'read ownership uses the reads field of the full task format',
      protects: 'A task that reads a file while another task is changing it.',
    }),
  // Friction: soft (the default, owner 15.12, LOCK-SOFT-2) lets two tasks that own the same ordinary file run at once
  // with a SOFT LOCK note; the hard paths still block. "hard" brings back the old block on every file overlap.
  row('locks', 'files', 'object', 'File locks',
    'mode soft (default): two tasks that own the same ordinary file both start, with a SOFT LOCK note, and merge one at a ' +
    'time; an overlap on a hard path (a migration, a protected path, a hotspot, CLAUDE*.md, README.md or an entry of hard) ' +
    'still blocks. mode hard: every file overlap blocks. hard: null = the built-in list (package and lock files, ' +
    'snapshots and generated files); a list replaces it.',
    { protects: 'Two tasks changing the same sensitive file at once, so one merge breaks the other.' }),
  row('hotspots', 'files', 'list', 'Hotspots',
    'Shared config blocks parallel tracks break each other on; only an agreed change gets through. Empty = off.',
    {
      fullWhy: 'hotspot changes are agreed in the full task format (hotspot_patch)',
      protects: 'Parallel tracks that break each other in a shared config block.',
    }),
  row('contextGuard.blockOtherChats', 'files', 'onoff', 'Stop other chats at 400k',
    'Chats that are not the orchestrator are stopped at 400k context instead of only getting the notice.',
    { protects: 'A chat other than the orchestrator that keeps going past 400k context.' }),
]);

module.exports = { ROWS };
