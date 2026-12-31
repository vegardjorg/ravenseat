// =============================================================
// settingsRegistry.js: one row per setting, the single list the board, the CLI, the docs and doctor are meant to read.
//
// Why: the settings live in five places (queue.config.json, queue.json limits and switches, environment variables,
// browser storage) with explanations in three (code comments, the example file, queue.md), and those had drifted. The
// design is plans/innstillinger-vurdering-2026-11-12.md (owner decision 2026-11-12: as recommended). This file is step
// 3 of it: the rows. lib/settingsView.js reads them for `ravenseat settings` (cli/settings.mjs, with the shared writer
// `settings set`) and for the board's grouped panel (/api/settings, /api/setting); the doctor row comes later.
//
// A row:
//   key            the path inside the file `store` names: "push.mode" in queue.config.json, "limits.maxConcurrent" or
//                  "guidance" in queue.json. A key under features keeps its dot ("features.<module>.<part>").
//   category       one of CATEGORIES (the seventeen groups, each with its basic settings first, the advanced ones under)
//   level          'basic' | 'advanced' (advanced shows the visible label LABELS.advanced, folded in its category)
//   modes          ['lite', 'full'] or ['full'] (full only: lite hides it behind one line, LABELS.fullOnly)
//   fullWhy        one line why a full-only row means nothing in lite; null otherwise
//   store          'config' (queue.config.json, the project's, committed) | 'queue' (queue.json, one person's).
//                  Where the board and the CLI write it; for helpers, board switches and auto-accept the queue.json value
//                  wins over the one in queue.config.json.
//   edit           'set' (a command or the board can write it) | 'file' (lists, objects, commands: edit the file)
//                  | 'read' (shown, never written)
//   type           'onoff' | 'integer' | 'number' | 'text' | 'choice' | 'list' | 'object' (covers its subtree)
//   title, explanation  the short name and one or two sentences, in English
//   defaultByMode  { lite, full } when the default follows the mode (gitSurface, dependencyFiles); else null
//   choices        the values of a choice row, strongest first; else null
//   weakens        (value, standard) => true when the value gives less protection than the standard; else null
//   protects, whyNot, changes  the three texts of the warning dialog, the CLI warning and doctor; required with weakens.
//                  protects (one short sentence) is also set on a guard with no weakening value, and the board ("Protects
//                  against: ...") and `ravenseat settings <key>` show it for every row that has it (finding M1); an
//                  advice row has none
//   requires       the rows this one needs to have any effect, or null: "key" (that row must be on: not false, off, none,
//                  0 or empty) or "key=value" (it must have that value, as the CLI writes it: "push.mode=owner"). Only where
//                  the code really ignores the row while the parent is off, read in the code (finding M3 of
//                  plans/gjennomgang-friksjon-innstillinger-2026-11-17.md, owner decision). The board and `ravenseat
//                  settings` show it ("Has effect only when ...", [needs ...]) and mark the row while it has no effect
//                  (lib/settingsView.js); it is never hidden, and no default or behavior follows from it. A parent in
//                  another group is named in the explanation (the registry test checks it, and that there are no cycles).
//
// INTERNAL lists keys in STANDARD that are not settings a person changes (old names that are still read:
// board.updateCheck for updates.check, modules and projectModuleSuggestion for areas and projectAreaSuggestion). QUEUE_ONLY lists the queue.json
// keys that have no counterpart in STANDARD. The coverage test (lib/__tests__/settingsRegistry.test.ts) fails when a key
// in STANDARD, a limit, a cloud setting, a board switch or a module has no row.
//
// CORE (SETTINGS-HIDE-1, owner 14.12) lists the public rows: only they are listed by the board, `ravenseat settings`,
// `settings advise` and the main tables of the docs. Every other row is internal: read as before, never listed. A
// ratchet test keeps the public count from growing. TUNABLE (SETTINGS-TUNE-1, owner 14.12) is the tier between: internal
// rows that are real project or machine tuning, which prune and doctor keep and `settings --changed` and advise show.
//
// Owner decisions B1-B5 (plans/ROADMAP.md): B1 (agentPushBlock.enabled), B2 (gateEvidence.mode, .external: gates,
// advanced, both modes, choices own/external/off, external and off weaken) and B3 (agentGuard.enabled, .except) have
// their rows, and so does B4 (ownership.sharedPatchCollides: files, advanced, full only because shared_patch is the full
// task format, weakens when false). Owner decision 2026-11-12 also made `mode lite` (switching a full project) and
// `cloud.collect auto` confirmed weakenings; `guidance quiet` and `kickstart gates` are not. The rest get their rows in
// the same task that adds the key to STANDARD (the coverage test turns red until it does). B5 (history.rotateTimeLog,
// .archiveDoneAfterDays: history, advanced, both modes) has its rows too: performance, not a guard, so turning either
// off is an INFO line in doctor (lib/settingsView.js historyLines), never a weakening.
// Also later: the environment variables (QUEUE_LOAD_ADAPTIVE, QUEUE_GATE_QUEUE, CONTEXT_BLOCK_OTHERS, the context limits,
// DISABLE_UPDATES, TZ) as read-only rows, and the per-viewer browser choices (theme, mascot) if the board lists them.
//
// Where the parts live (SPLIT-1, 2026-11-23): the rows were one list in this file, which nearly every task added a row
// to, so it was the main merge-conflict spot. They now sit in one file per settings area, and this file puts them back
// together in the same order (AREAS below), with the same exports:
//   this file              the contract above, LABELS, CATEGORIES, INTERNAL, QUEUE_ONLY, SETTINGS (assembled), rowFor
//   settings/rowKit.js     row() and its defaults, the weakens builders, BOTH/FULL, BASIC, QUEUE, the full-only reasons
//   settings/requires.js   REQUIRES (one table, so each entry names the code that ignores the row)
//   settings/project.js    Project and git, Limits and cost, Machine load
//   settings/gates.js      Gates, Tests and evidence, Checks tab and learning
//   settings/guards.js     File and read guards, Command and secret guards
//   settings/permissions.js  Permission prompts (PERM-3)
//   settings/push.js       Merge and push
//   settings/review.js     Review and agents, Scope and catalog
//   settings/board.js      Board and advice, Cloud
//   settings/plans.js      Plans and focus, History and storage, Private and sharing
// A new setting: its row goes into the area file of its category, inside that category's section, with its "Friction:"
// comment; a `requires` goes into settings/requires.js. Nothing in this file changes for a new row.
//
// Pure data and small pure functions. Used by lib/settingsView.js (the CLI, the board's panel and doctor),
// cli/settings.mjs, lib/queueBoard.js and queue-board.mjs. Tested in lib/__tests__/settingsRegistry.test.ts (coverage, complete rows,
// and the REQUIRES entries from the split).
// =============================================================
'use strict';

const MR = require('./modelRouting.js');

/** The visible labels (the owner wants advanced marked, inside each category, not in a pile of its own). */
const LABELS = Object.freeze({ advanced: 'Advanced', fullOnly: 'Full mode only' });

/**
 * The seventeen categories, in the order they are shown. `note` (optional) is one line shown under the title, on the board
 * and in `ravenseat settings`, for what the rows of a group share and no single row can say.
 *
 * Owner decision 2026-11-17 (plans/gjennomgang-friksjon-innstillinger-2026-11-17.md, H2, L1, M7): "Gates and checks"
 * held 55 rows and "Review and agents" 32, so they were split into Gates, Tests and evidence, Checks tab and learning,
 * and Scope and catalog. No key changed (learning.* stays the name space of the learning loop); only the group a row is
 * shown in. The three sources of guard proposals share the learning group and its note, and keep their defaults.
 * Owner decision 2026-11-18: "Agent guards" (29 rows, all Advanced) was split the same way into File and read guards
 * (what a track may write, read and change: protected paths, control files, git hooks, read limits) and Command and
 * secret guards (what an agent may run or send out: push, network, deploy, approvals, the secret scans and the opt-in
 * checks). Each has its main switch under Basic (controlFiles.guard, agentGuard.enabled). No key changed.
 */
const CATEGORIES = Object.freeze([
  { id: 'project', title: 'Project and git' },
  { id: 'limits', title: 'Limits and cost' },
  { id: 'load', title: 'Machine load' },
  { id: 'gates', title: 'Gates' },
  { id: 'tests', title: 'Tests and evidence' },
  {
    id: 'learning',
    title: 'Checks tab and learning',
    note:
      'Three sources can propose a task that builds a new guard: a failure that keeps repeating (inspection.mode, on), ' +
      'a known bug (gates.fromKnownBugs, propose) and the finding log (learning.proposals, off). Together they keep at ' +
      'most three proposals open, and each one waits for your approval, so none of them starts work by itself. The ' +
      'finding log source is an opt-in check, off until you turn it on, since its proposals ask for your time.',
  },
  { id: 'files', title: 'File and read guards' },
  { id: 'guards', title: 'Command and secret guards' },
  // PERM-3 (plans/orchestrator-permissions-2026-12-07.md section 8): the allow and ask rules Ravenseat keeps in
  // .claude/settings.local.json, a master switch and six groups, so every allowance has an off switch the owner sees.
  { id: 'permissions', title: 'Permission prompts' },
  { id: 'push', title: 'Merge and push' },
  { id: 'private', title: 'Private and sharing' },
  { id: 'review', title: 'Review and agents' },
  { id: 'scope', title: 'Scope and catalog' },
  { id: 'board', title: 'Board and advice' },
  { id: 'cloud', title: 'Cloud' },
  { id: 'plans', title: 'Plans and focus' },
  { id: 'history', title: 'History and storage' },
]);

/** Keys in STANDARD that are not settings (none today; a key goes here only with a comment saying why). */
// board.updateCheck: the old name of updates.check (0u3). Still read (false turns the check off), but not shown as a
// setting of its own, so the board and `ravenseat settings` show one switch.
// modules and projectModuleSuggestion: the old names of areas and projectAreaSuggestion (IN-8). Still read when the new
// key is not set (lib/queueConfig.js resolveOwn), and doctor names the new key in an INFO row; one row each, the new name.
// push.prepush and push.prepushTimeoutSec (B7-SETTINGS-PRUNE-PERMS, audit 2.7): the pre-push command and its time limit
// (lib/prepushEvidence.js). In STANDARD so doctor does not call them unknown; a command is edited in the file only, so
// no row: `settings set` and the board never write a command line.
// hooks (HOOKS-1): the user's lifecycle hook commands, a free-form map of event to argv lists (lib/userHooks.js,
// plugin/docs/queue/user-hooks.md). In STANDARD so doctor does not call it unknown; commands are edited in the file only.
// mirrorPairs (CONTEXTPACK-CALLERS-1): project-specific mirror file pairs (`[{ a, b, why }]`, lib/ownershipHints.js).
// In STANDARD so doctor does not call it unknown; edited in queue.config.json directly, no board UI row needed.
// gates.guardDir (WEEKEND-REVIEW-1): the folder for a gate task's new test file (lib/knownBugGate.js gateTestFile). Set
// once per project, in the file only, so no row.
// clientRoutes (ROUTE-HELPERS-1): a map from a role to a client (lib/clientRoutes.js). It says which company gets code to
// review, so it is written in the file by hand and checked by doctor; no row.
const INTERNAL = Object.freeze([
  'clientRoutes',
  'board.updateCheck',
  'modules',
  'projectModuleSuggestion',
  'push.prepush',
  'push.prepushTimeoutSec',
  'hooks',
  'plugins',
  'pluginDecides',
  'mirrorPairs',
  'gates.guardDir',
  'projectsGlance.enabled',
]);

/** queue.json keys with no counterpart in STANDARD (the limits are checked against LIMIT_NAME and LIMIT_EXTRA instead). */
const QUEUE_ONLY = Object.freeze(['guidance', 'checksPanel.mode', 'checksPanel.marker']);

const { REQUIRES } = require('./settings/requires.js');

/**
 * The dialog alert rows (AUTO-3, owner 09.12.2026: one approval dialog froze the queue 4 h 20 min overnight). Kept here
 * because the task owns this file and not lib/settings/board.js; they can move there unchanged. Friction: none; the
 * hook always exits 0 and never blocks, and the alert is advice, not a guard, so off is no weakening.
 */
const DIALOG_ALERT = (() => {
  const { row } = require('./settings/rowKit.js');
  return Object.freeze({
    ROWS: Object.freeze([
      row('notify.enabled', 'board', 'onoff', 'Alert on a waiting dialog',
        'When a dialog in the main session (a permission prompt, or Claude waiting for your input) has waited ' +
        'notify.afterMin minutes, one alert per dialog goes to the desktop and to notify.command, and the wait is ' +
        'counted in the time log. Off: no alert and no count.'),
      row('notify.afterMin', 'board', 'number', 'Alert after (minutes)',
        'How long a dialog waits before its one alert, 1 to 1440 minutes. Has effect only when notify.enabled is on.'),
      row('notify.command', 'board', 'list', 'Alert command',
        'A command that gets the alert, for example a push to your phone: the program and its arguments as a list, run ' +
        'without a shell, with the text (fixed words and minutes, nothing from the queue) as the last argument. Empty: ' +
        'the desktop only.'),
    ]),
  });
})();

/**
 * The autonomy switch (GATE-AUTO-RECV, PL-AUTONOMY-1 step 2; plans/deterministisk-mellomlag-arkitektur-2026-12-14.md):
 * one coarse switch for the deterministic steps pulse-check takes by itself (lib/autonomy.js). Kept here like the dialog
 * alert rows, since the task owns this file and not lib/settings/push.js; it can move there unchanged. Friction: none
 * while off (the default in the trial period); safe or full only skip a turn the orchestrator spent on the same command,
 * and every check of that command still runs, so it is no weakening.
 */
const AUTONOMY = (() => {
  const { row } = require('./settings/rowKit.js');
  return Object.freeze({
    ROWS: Object.freeze([
      row('autonomy.transitions', 'push', 'choice', 'Deterministic steps pulse-check takes by itself',
        'off (the default): pulse-check only names the next command. safe or full: a DONE delivery whose RESULT line has ' +
        'head= equal to its branch tip, gates TARGETED or OK and no owner questions is received by pulse-check itself ' +
        '(the same receive, once per task and head); anything else keeps its RECEIVE line.',
        { choices: ['off', 'safe', 'full'] }),
    ]),
  });
})();

/**
 * The area files, in the order their rows are shown (lib/settings/). Each holds the rows of one or a few categories,
 * in the sections the single list had (the numbers are the CATEGORIES order; Private and sharing, 9, sits in History).
 */
const AREAS = Object.freeze([
  require('./settings/project.js'), // sections 1, 2, 3
  require('./settings/stuck.js'), // section 3b, the stuck sweep (JAM-9)
  require('./settings/gates.js'), // sections 4, 5, 6
  require('./settings/guards.js'), // section 7
  require('./settings/permissions.js'), // section 7b, Permission prompts (PERM-3; after 7, so the numbers of the others stay)
  require('./settings/push.js'), // section 8
  require('./settings/review.js'), // sections 10, 11
  require('./settings/board.js'), // sections 12, 13
  require('./settings/plans.js'), // sections 14, 15
  DIALOG_ALERT, // Board and advice: the dialog alert (AUTO-3, below)
  AUTONOMY, // Merge and push: autonomy.transitions (GATE-AUTO-RECV, above)
]);

/**
 * The tooltip of a row (BOARD-SETTINGS-TIPS-1, owner 19.12: "Tooltips on all relevant settings. Night window is not
 * self explanatory."): what it does, what the value means, the default and what a change does, in one or two plain
 * sentences of at most 200 characters (board/tips.js TIP_MAX). Kept here, one text per key, so the board (the row's
 * title, control and "?") and later `ravenseat settings` show the same words; the area files under settings/ need no
 * edit. "Default: <value>." names the value `ravenseat settings` shows as the default; the registry test compares it
 * with the code's default (DEFAULT_LIMITS for the limits) and fails for a public row without a tip.
 */
const TIPS = Object.freeze({
  mode: 'Lite runs the core loop with one task type; full adds classes, focus, the batch queue and deeper review. Switching changes which settings apply. Default: full.',
  baseBranch: 'The branch every track merges into and batches are pushed from. Change it in queue.config.json. Default: main.',
  remote: 'The git remote that pushes and cloud sessions use. Change it only when your remote has another name. Default: origin.',
  branchPrefix: 'Each queue task runs on a branch named prefix + task id. A new prefix applies to tasks started after the change. Default: queue/.',
  productionBranch: 'The branch that goes live; doctor warns when it is the same as the base branch. Empty means unknown and nothing is checked. Default: none.',
  sharedLinks: 'Folders linked into every agent worktree instead of installed again. Remove one to give each track its own copy. Default: node_modules.',
  repos: "Short names for other repos' folders, so a task can wait for a task in another repo's queue (only read). Empty turns it off. Default: none.",
  'limits.maxConcurrent': 'How many agents the queue runs at once; picked tasks do not count. Higher runs more in parallel and loads the machine and quota more. Default: 5 (a new queue starts at 3).',
  'limits.dailyBudget': "A USD cap on today's usage (API equivalent). When it is reached no new tasks start; running ones finish. off = no cap. Default: off.",
  'limits.nightRun': 'On: new tasks also start in the night window. Off: no new tasks start inside it; what is running finishes. Default: on.',
  'limits.nightWindow': 'Local time, start-end in whole hours: 23-06 is 23:00 to 06:00 over midnight. Inside it, Night run off pauses new tasks and approvals.mode night queues questions, no dialogs. Default: 23-06.',
  'approvals.mode': 'ask: a guard question is a dialog. queue: never a dialog, the line waits as an owner question. night: queue inside the night window, ask outside it. Default: ask.',
  'usageLimit.pause': "At the subscription's usage limit no new tracks or fix rounds start until the reset time. Off: they keep starting. Default: on.",
  models: "Which model each agent uses, by agent name; byClass and effortByClass set model and effort per task class. Empty uses the model in each agent's own file. Default: none.",
  'gateQueue.slots': 'How many heavy gate runs the machine runs at once. More slots finish gates sooner, but parallel tracks slow each other down. Default: 1.',
  'tracks.autoMerge': 'On: automatic merges take tracks a launcher or a plugin started, without the agent guards or a look at the code first. Off: those tracks wait for a merge by hand. Default: off.',
  'gates.quick': 'The commands a track runs before it delivers, edited in queue.config.json (ravenseat kickstart gates --apply sets them up). Default: none.',
  'gates.full': 'The commands receive and merge run. Empty runs nothing and counts as green, so set it up with ravenseat kickstart gates --apply. Default: none.',
  'gates.precheck': "Fast checks before the full gate that stop at the first red one. Empty uses the project's standard checks; [] turns the precheck off. Default: none.",
  'gates.timeoutSec': "Seconds a track's own gate run may take before it counts as red. Empty uses the base gate's time limit; 0 means no limit. Default: none.",
  'tests.runFiles': 'The command ravenseat test runs for named test files, e.g. npx vitest run {files}. Empty: ravenseat test refuses. Default: none.',
  'gates.failFast': 'On: a full gate stops at its first red or timed-out command; the rest are SKIPPED and the run stays red. Off: every command runs. Default: off.',
  'baseGate.enabled': 'After each merge the new base tip is checked, and a red base stops further merges until it is green. false skips the check (doctor reports it). Default: auto.',
  'gates.redOnBaseStrict': 'On: merge stops on a fix task without a test that fails on the base (--allow-no-test merges past it, logged). Off: one warning at receive. Default: off.',
  'testWeakening.enabled': 'On: receive warns about deleted or moved test files and added skip or focus markers. Off: no such warning. Default: on.',
  protectedPaths: 'Paths a track may change only when its task owns them: hooks, settings, agents, queue scripts, test configs. Edit the list in queue.config.json; the core floor always stays.',
  'secretScan.enabled': 'On: the added lines of a push are scanned for secrets, and a hit asks first, naming the file and line. Off: no scan. Default: on.',
  'secretScan.atReceive': "On: receive scans a track's own commits for secrets, and a hit blocks the merge until a clean receive. Off: receive does not scan. Default: off.",
  deployCommands: 'The push guard asks before any command that starts with one of these, such as a deploy script. Empty: no deploy check. Default: none.',
  'approvals.overrideWord': 'Answer with this word and the newest held step goes through, once. One word of 3 to 30 letters or digits; none turns it off. Default: override.',
  'approvals.ask': 'On: Claude Code asks you before the main session overrides a guard (--allow-*, --force*, --by owner and the like). Off: your yes in the chat counts. Default: off.',
  'push.mode': 'Who pushes the base branch: owner (only when you say push), threshold (when a batch is ready) or per-merge (after each merge). Default: owner.',
  'push.pr': 'draft: push-check points to ravenseat pr, one draft pull request per batch after a preview and your yes. off: it does not, but the command works when you ask. Default: off.',
  'merge.deliver': 'local: merge into the local base. pull-request: send the task\'s branch and open one ready PR on GitHub, never merged by Ravenseat. Choosing it is your yes to these. Default: local.',
  'push.ciWatch': 'github: after a batch push the CI runs are followed, and a failure becomes a fix task. off: nothing is followed. Default: off.',
  'push.ciProof': 'On: a tip where every workflow in push.ciProofWorkflows already finished green counts as the full gate. Off: only a local full gate or delta proof counts. Default: off.',
  'push.ciProofWorkflows': 'The GitHub workflow names whose runs must be green on exactly the tip for the CI proof. Empty: no CI proof. Default: none.',
  'push.prepushRequired': 'On, with push.prepush set: a push waits for a green full gate, CI or pre-push proof on the tip. Off: a missing proof blocks nothing; a red gate still does. Default: on.',
  'migrations.folder': 'The folder with numbered database migrations. Empty turns the whole migration flow off. Default: none.',
  'gates.byClass': 'Quick gate commands per task class (U, K, D, D+); a class without an entry runs gates.quick. Empty: every class runs gates.quick. Default: none.',
  'gates.raisePaths': 'Paths whose change runs a track on the D+ gate list whatever its class. Empty: the protected paths do that. Default: none.',
  helpers: 'Optional reviewers on top of the fixed ones. Switch each one on or off in the Helper agents tab or with ravenseat helpers on|off.',
  'review.classK': 'On: small tasks (class K) get reviewers as before. Off: when the quick gate ran tests green they merge with no reviewer; security changes still get one. Default: on.',
  'planReview.classes': 'The task classes that get a plan review. A task in an accepted sensitive zone gets it whatever its class. Default: D+.',
  guidance: 'guided: advice about CI, gates and checks. quiet: no advice; guards and facts stay. Only for you. Default: guided.',
  'ownerQuestions.mode': 'remind: questions are listed in the chat with a waiting count, never a blocking dialog while work can run. dialog: a dialog as soon as one appears. Default: remind.',
  'issues.poll.enabled': "On: the open GitHub issues are fetched in the background once per interval (read only, your gh login), and new ones are named. Off: nothing is fetched. Default: off.",
  'issues.poll.interval': 'The time between two GitHub issue fetches while the timer is on, from every 15 minutes to once a day. Default: 24h.',
  'cloud.collect': 'When a cloud session finishes. off: you run the steps. ask: the orchestrator asks. auto: it fetches and runs the local gates without asking. Default: ask.',
  'cloud.send': 'auto: ravenseat fill sends suitable tasks to your cloud routine by itself, up to cloud.maxSessions. off: you start cloud sessions yourself. Default: off.',
  'share.queueData': 'On: queue.json and the plan register are in this repo\'s git, for the people in it. Turn it on with ravenseat share on, which explains first. For a copy you can restore: ravenseat backup. Default: off.',
  'history.archiveDoneAfterDays': 'Done and cancelled tasks untouched this many days move to queue-archive.json, where info and statistics still find them. None keeps all. Default: 30.',
});

/** The row with its tooltip (TIPS) as the field `tip`; a row without one is returned as it is. Keeps advise() hidden. */
function withTip(r) {
  const tip = TIPS[r.key];
  if (!tip) return r;
  const out = Object.defineProperties({}, Object.getOwnPropertyDescriptors(r));
  Object.defineProperty(out, 'tip', { value: tip, enumerable: true });
  return Object.freeze(out);
}

/** Every row, the area files one after the other. */
const SETTINGS = Object.freeze(AREAS.flatMap((area) => area.ROWS).map(withTip));

/** The keys under `models` that are no agent: the class routing (lib/modelRouting.js) and two statistics names. */
const NOT_AGENTS = new Set(['byclass', 'effortbyclass', 'orchestrator', 'unknown']);

/**
 * The agents a models.<agent> setting can reach: the plugin's own, and the agent files of the project and the user, by
 * file name and by the `name:` in the file (Claude Code goes by that one). Empty when no agent folder can be read.
 * `dirs` replaces the project's and the user's .claude folder in a test.
 */
function agentNames(dirs) {
  const fs = require('node:fs');
  const path = require('node:path');
  const out = new Set(require('./helperFiles.js').pluginAgentNames());
  for (const dir of dirs ?? [path.join(require('./projectRoot.js').roots().main, '.claude'), require('./clients/claude/folder.js').claudeDir()]) {
    let files = [];
    try {
      files = fs.readdirSync(path.join(dir, 'agents'), { recursive: true }).map(String);
    } catch {
      // error-ignored: no agents folder here adds no name
    }
    for (const f of files.filter((x) => x.endsWith('.md'))) {
      out.add(path.basename(f, '.md'));
      try {
        const name = /^name:[ \t]*["']?([\w-]+)/m.exec(fs.readFileSync(path.join(dir, 'agents', f), 'utf8'))?.[1];
        if (name) out.add(name);
      } catch {
        // error-ignored: a file that cannot be read keeps its file name, and the files after it still count
      }
    }
  }
  return out;
}

/**
 * The agent name in a `models.<agent>` key, or null (class routing, a dotted or malformed name, any other key, or a name
 * no agent has: such a setting would be saved and never used). `agents` replaces the names in a test.
 */
function modelAgent(key, agents = agentNames) {
  const name = /^models\.([a-z][a-z0-9_-]{0,59})$/i.exec(String(key ?? ''))?.[1];
  if (!name || NOT_AGENTS.has(name.toLowerCase()) || name in {}) return null;
  const known = agents(); // no argument: the default folders
  return !known.size || known.has(name) ? name : null; // no agent folder at all: nothing to check the name against
}

/**
 * The row of one agent's model (STATS-THINKING-BOX-1, owner 22.12: "Allow models.<agent> in /api/setting"), so the board
 * and `ravenseat settings set` can write one name of the `models` object, which itself stays edited in the file. Made
 * on request and never in SETTINGS: the agents are the project's, so there is no fixed list of rows. `none` counts as
 * not set (lib/clients/claude/dispatch.js modelFor). Friction: none; a model choice weakens no guard.
 */
function modelRow(agent) {
  const { row } = require('./settings/rowKit.js');
  return row(`models.${agent}`, 'limits', 'choice', `Model for ${agent}`,
    `The model new ${agent} agents start with. none = the model in the agent's own file.`,
    { choices: ['fable', 'opus', 'sonnet', 'haiku', 'none'] });
}

/**
 * The row of one task class's model or effort (MODEL-CLASS-SET-1, owner 22.12): models.byClass.<class> and
 * models.effortByClass.<class>, made on request like modelRow. An unknown class has a row too, one that takes no value,
 * so the CLI and the board refuse it with the classes in the text (lib/settingsView.js parseValue). Friction: none; a
 * model choice weakens no guard.
 */
function classRow({ field, cls }) {
  const { row } = require('./settings/rowKit.js');
  if (field === 'byClass')
    return row(`models.byClass.${cls}`, 'limits', 'text', `Model for class ${cls}`,
      `The model new class ${cls} tracks start with; a task's own model wins. none = the client's default.`);
  return row(`models.effortByClass.${cls}`, 'limits', 'choice', `Effort for class ${cls}`,
    `The reasoning effort new class ${cls} tracks start with; a task's own effort wins. none = the class default (high for D and D+, medium for K and U).`,
    { choices: [...MR.EFFORT_LEVELS, 'none'] });
}

/** The row for a key, or null. models.<agent> and a task class's model or effort have a row of their own (modelRow, classRow), though not in SETTINGS. */
function rowFor(key) {
  const agent = modelAgent(key);
  if (agent) return modelRow(agent);
  const route = MR.classRoute(key);
  return route ? classRow(route) : (SETTINGS.find((r) => r.key === key) ?? null);
}

/**
 * The public settings (SETTINGS-HIDE-1, owner 14.12, phase 1 of the settings cut; the core list of SETTINGS-PRUNE-1
 * section 2, approved as 46 keys). Only these are listed on the board, by `ravenseat settings`, by `settings advise` and
 * in the main tables of docs/queue/configuration.md. Every other row is internal: it keeps its row, its default and its
 * code path, a queue.config.json that sets it keeps working, and `ravenseat settings <key>` still shows it in full, but
 * it is not listed. The safety rows among them stay hidden only, each its own key, never merged into one switch.
 * Doctor names an internal key the project's file still sets in one INFO line (lib/settingsView.js internalLine), and
 * `ravenseat settings prune` removes such keys (diff first, --yes to write).
 * Kept as one list here, so the area files under settings/ need no edit; a row becomes public only by being added here,
 * and the ratchet in lib/__tests__/settingsRegistry.test.ts fails when the public count goes above what this task left.
 */
const CORE = Object.freeze([
  // Project and git: where merges and pushes go, what a worktree links, more than one repo.
  'mode', 'baseBranch', 'remote', 'branchPrefix', 'productionBranch', 'sharedLinks', 'repos',
  // Limits and cost: cost and unattended work.
  'limits.maxConcurrent', 'limits.dailyBudget', 'limits.nightRun', 'limits.nightWindow',
  'usageLimit.pause', 'models', 'tracks.autoMerge',
  // Gates: how the project's tests run, machine load, weakened tests.
  'gates.quick', 'gates.full', 'gates.byClass', 'gates.raisePaths', 'gates.precheck', 'gates.failFast',
  'gates.timeoutSec', 'tests.runFiles', 'gateQueue.slots', 'baseGate.enabled', 'gates.redOnBaseStrict',
  'testWeakening.enabled',
  // Guards: secrets out, deploys, dialogs, protected paths.
  'secretScan.enabled', 'secretScan.atReceive', 'deployCommands', 'approvals.ask', 'approvals.overrideWord', 'protectedPaths',
  // Push: what is checked before data leaves the machine, and the database.
  'push.mode', 'push.pr', 'push.ciWatch', 'push.ciProof', 'push.ciProofWorkflows', 'push.prepushRequired', 'migrations.folder',
  // PR-FLOW-1: how a finished task leaves the machine, so it is chosen here and on the board.
  'merge.deliver',
  // Review: who reviews, and which classes get the plan review.
  'helpers', 'planReview.classes', 'review.classK',
  // Board and talk.
  'ownerQuestions.mode', 'guidance', 'history.archiveDoneAfterDays',
  // ISSUES-POLL-1 (owner 18.12: "a setting, open and reachable on the board"): the issue timer's switch and interval.
  'issues.poll.enabled', 'issues.poll.interval',
  // Data out: what leaves the machine.
  'cloud.send', 'cloud.collect', 'share.queueData',
]);

const CORE_SET = new Set(CORE);

/** True for a public row (in CORE, or one agent's or class's part of the public `models`); every other row is internal (read, never listed). */
function isPublic(key) {
  return CORE_SET.has(key) || modelAgent(key) !== null || MR.classRoute(key)?.known === true;
}

/** The public rows, in registry order. */
const PUBLIC_SETTINGS = Object.freeze(SETTINGS.filter((r) => isPublic(r.key)));

/**
 * The tunable tier (SETTINGS-TUNE-1, owner 14.12): internal rows that are real project or machine tuning, so a value in
 * queue.config.json is meant to stay. A key qualifies only when doctor, machine, advise or the orchestrator would really
 * set it differently for a concrete machine, repo or debugging case. They stay unlisted by plain `ravenseat settings`
 * and the board (only CORE is), but:
 *   - doctor's internal INFO line (lib/settingsView.js internalLine) never names them and `settings prune` never removes
 *     them (internalSet leaves them out);
 *   - `ravenseat settings --changed` lists one that differs from its default, marked [tunable];
 *   - `settings advise` may propose them (ADVISED_SETTINGS); advise only prints a command, so a key with `weakens` is
 *     still written only through `settings set`, which asks the owner for a weakening.
 * Every other internal row stays a candidate for the later cuts (SETTINGS-CUT-B, B2, C). Never in CORE as well; the
 * ratchet in lib/__tests__/settingsRegistry.test.ts caps the count like CORE's.
 */
const TUNABLE = Object.freeze([
  // Scope notes: names this repo generates or vendors.
  'scopeNotes.ignoreNames',
  // Machine load: RAM, cores and disk of this machine.
  'loadGuard.minFreeMemoryPct', 'loadGuard.allSlotsFreeMemoryPct', 'loadGuard.allSlotsCpuPct', 'loadGuard.minFreeDiskGb',
  'gateQueue.enabled', 'gateQueue.heavyAfterSec', 'gateQueue.maxWaitMin',
  'testChanged.workers', 'testChanged.adaptLoad', 'testChanged.testTimeoutSec',
  'processGuard.autoKill', 'processGuard.lowerPriority',
  // The shape of this repo.
  'guards.agentPackages', 'hotspots', 'dependencyFiles', 'excludeBranches', 'identity.allow', 'documentFolders',
  'receiveChecks.wideProbe', 'receiveChecks.wideShare', 'locks',
  'gates.clean.dependencies', 'gates.clean.copy', 'gates.clean.include', 'gates.clean.keepOnRed',
  // Model, plan and account: context sizes and the quota week.
  'fixRound.continueWithinMin', 'fixRound.continueMaxContextK', 'trackContext.partialK',
  'capacity.resetDay', 'capacity.resetClock', 'capacity.timeZone', 'capacity.providerCommand',
]);

const TUNABLE_SET = new Set(TUNABLE);

/** True for a tunable row (TUNABLE): internal, unlisted, but kept by prune and doctor and open to advise. */
function isTunable(key) {
  return TUNABLE_SET.has(key);
}

/**
 * The rows `settings advise` (and doctor's advice row) may propose: the public rows, the tunable ones, and every row
 * with advise() (lib/settingsAdvise.js ADVISED_KEYS), in registry order. B7-SETTINGS-PRUNE-PERMS (audit 2.7): an
 * internal row with advice (limits.maxDb, review.packs, push.controlsWarning) was left out, so its advice never showed.
 */
const ADVISED_SETTINGS = Object.freeze(SETTINGS.filter((r) => isPublic(r.key) || isTunable(r.key) || typeof r.advise === 'function'));

module.exports = {
  LABELS,
  CATEGORIES,
  INTERNAL,
  QUEUE_ONLY,
  SETTINGS,
  REQUIRES,
  rowFor,
  modelAgent,
  agentNames,
  CORE,
  isPublic,
  PUBLIC_SETTINGS,
  TUNABLE,
  isTunable,
  ADVISED_SETTINGS,
  TIPS,
};
