#!/usr/bin/env node
// =============================================================
// queue.mjs: work queue for continuous parallel work with Claude Code agents.
//
// The queue lives in <dataFolder>/queue.json (default scripts/.queue/, gitignored), so it survives the orchestrator's conversation
// being compacted or restarted. Anyone with Bash (orchestrator, planners, reviewers, tracks) can add
// work. Writes happen under a file lock (mkdir is atomic) and via a temporary file + rename, so two concurrent writers
// do not corrupt the file. The logic (what can start, priority, limits) is in lib/queueLogic.js; the project's settings
// (baseBranch, branchPrefix, gates, migrations, architecture rules) live in queue.config.json (lib/queueConfig.js).
// The queue and the commands are described in docs/queue.md, the orchestrator loop in docs/orchestration.md, the tracks' protocol in
// docs/mission-template.md and the plan register in docs/plan-register.md.
//
// "Base branch" in the usage texts is config().baseBranch (the integration branch everything is merged into), and the queue
// branches are named <branchPrefix><id> (default queue/<id>).
//
// Usage: one small file per command word, usage/<command>.txt (`ravenseat help <command>` prints it, `ravenseat help all`
// every command), and the notes that belong to no single command (exit codes, task fields, the guards, low parallelism)
// in usage/topics/<topic>.txt (`ravenseat help <topic>`). A new command or flag edits its own usage file, not this one;
// usage/index.js reads them (review 2026-12-10, section 2.2: this comment was 988 lines).
// =============================================================

// The layout: this file is the dispatch on the command word. The code of the commands is in
// cli/, one module per area (tasks, taskEdit, view, owner, decide, run, merge, cost, doctor, finding, helpers, orchestrator, projects, batch,
// cloud, wait, plans with planShared, planCheck and planDoc), with the shared state in cli/context.mjs and the shared track
// helpers in cli/tracks.mjs. The usage text is in usage/ (see above); lib/cliHelp.js and usage/index.js print it.
// Each branch loads its own module with import() (review 2026-11-11, E2): a command loads context.mjs and the one module
// it runs (and what that module imports), not all of them. __tests__/queueDispatch.test.ts reads the branches and loads
// each module on its own, so a module that only worked after the others had loaded is caught there.
import fs from 'node:fs';
import { a, command, CONFIG, CLI, die, FILE, FOLDER, HERE, KK, require } from './cli/context.mjs';
// WINHIDE-1: every process call of a queue command defaults to windowsHide, however it was started (twice is one wrap).
require('./lib/hideWindows.cjs').installHideDefault();

// ---- Switched-off modules (features in queue.config.json, lib/queueConfig.js) ------------------------------------
// The commands of a module that is off answer that with exit 0 (not an error: the project chose it). The plan register
// is never switched off here: skills use it, only the board hides Plans.
const MODULE_COMMANDS = { cloud: 'cloud', 'cloud-package': 'cloud', 'cloud-bundles': 'cloud', follow: 'follow' };
// `cloud setup` and `cloud on` are how a project that has it off finds out what it needs and turns it on.
// Work that is still out there can be brought home with it off too (cloud.mjs says so at cloud off and in the pulse).
const CLOUD_WHILE_OFF = command === 'cloud' && ['setup', 'settings', 'set', 'on', 'off', 'check', 'collect', 'done', 'cancel'].includes(a[1]);
if (MODULE_COMMANDS[command] && !CLOUD_WHILE_OFF && !KK.featureOn(MODULE_COMMANDS[command], CONFIG)) {
  console.log(KK.featureOffText(MODULE_COMMANDS[command]));
  process.exit(0);
}

// TOKEN-14 (lib/showArgs.js): show's flags are checked before anything reads the queue; an unknown one fails in one
// line (exit 2) instead of printing the full table as if it were the answer.
if (command === 'show') {
  const bad = require('./lib/showArgs.js').showArgError(a.slice(1));
  if (bad) {
    console.error(bad);
    process.exit(2);
  }
}

// HOST-OWNER-1 (lib/approval/hostOwner.js): an owner call from under Codex or Antigravity is refused here, before any command
// or side effect, so no command needs a check of its own. A call that is not the owner's to say costs no process query.
{
  const refused = require('./lib/approval/hostOwner.js').check(
    {
      name: command,
      args: a.slice(1),
      config: CONFIG,
      queue: () => require('./lib/stateFile.js').readQueueOrEmpty(FILE),
      interactive: !!process.stdin.isTTY,
    },
    { folder: FOLDER },
  );
  if (refused) {
    // From a paired chat: the code that settles the message, so it is not tried again and does not hold the later ones.
    const { CHAT_ENV, EXIT_REFUSED } = require('./lib/pluginInbox.js');
    die(refused, process.env[CHAT_ENV] ? EXIT_REFUSED : 1);
  }
}

// The stuck sweep's throttled run (JAM-9, lib/stuckPiggyback.js) rides on the commands that touch the queue.
// JAM-9d: show and a merge plan only report; they never start a receive or edit the queue.
let swept = null; // with the time log the sweep read, so show does not read it again
if (command === 'show' || (command === 'merge' && process.argv.includes('--plan'))) {
  swept = (await import('./cli/pulseCheck.mjs')).stuckPiggybackReport();
} else if (['fill', 'receive', 'merge', 'add', 'edit', 'wait'].includes(command)) {
  (await import('./cli/pulseCheck.mjs')).stuckPiggyback();
}

// UPGRADE-AUTO-1 (cli/update.mjs): after a plugin update, the first of these commands runs setup --upgrade itself, when the
// command is done and worked. A plan, a dry run, add --rules, add --warnings and fill --only-rounds only read, so they do
// not either, and nobody reads the pulse's background merge.
if (
  (['fill', 'add', 'receive', 'merge'].includes(command) || (command === 'orchestrator' && a[1] === 'pulse')) &&
  !a.includes('--dry') &&
  !(command === 'add' && (a.includes('--rules') || a.includes('--warnings'))) &&
  !(command === 'fill' && a.includes('--only-rounds')) &&
  !(command === 'merge' && (a.includes('--plan') || a.includes('--auto-batch-run')))
)
  await (await import('./cli/update.mjs')).upgradeSetupAtExit();

// PLUGIN-EVENTS-1: the background reader for plugins that watch the time log (lib/pluginPump.js). One look at the hooks
// object and for the readers' state folder when no plugin watches (a plugin that was turned off: its position is
// forgotten); else at most one detached start. The command never waits for it.
const startPluginReader = (cfg) => {
  if (Object.keys(cfg.hooks ?? {}).length || fs.existsSync(`${KK.dataFolder()}/plugin-events`))
    require('./lib/pluginPump.js').ensureReader({ root: cfg.root, folder: KK.dataFolder(), log: KK.timeLog(process.env, cfg), configFile: KK.configFile(), hooks: cfg.hooks });
};
startPluginReader(CONFIG);
// A plugin that this command turns on: started when the command has written the config.
if (['hooks', 'plugins'].includes(command) && a[1] === 'enable') process.on('exit', () => startPluginReader(KK.config({ fresh: true })));

// QUEUE-BACKUP-1 (lib/backup.js): the commands only the leading session runs start a due backup, a hidden process nobody
// waits for. No backup.json: one look at the disk. `wait` starts its own on its beat (cli/wait.mjs).
const backupOn = () => fs.existsSync(`${FOLDER}/${require('./lib/store/families.js').family('backup-choice').file}`);
const startBackup = (o = {}) => {
  try {
    return backupOn() ? require('./lib/backup.js').startDue({ root: CONFIG.root, folder: FOLDER, configFile: KK.configFile(), ...o }) : null;
  } catch {
    return null; // error-ignored: the backup never stops the command; it stays due, and backup status shows the last one
  }
};
const backupStart = ['pulse-check', 'fill', 'receive', 'merge'].includes(command) ? startBackup() : null;

// ---- Commands ----------------------------------------------------------------------------------------------
if (command === 'init') {
  (await import('./cli/tasks.mjs')).cmdInit();
} else if (command === 'mode') {
  (await import('./cli/tasks.mjs')).cmdMode();
} else if (command === 'add') {
  (await import('./cli/tasks.mjs')).cmdAdd();
} else if (command === 'show' && a[1] && !a[1].startsWith('-')) {
  // ravenseat show <id>: the same as ravenseat info <id>, rather than a summary that ignores the id
  (await import('./cli/view.mjs')).cmdInfo();
} else if (
  command === 'show' &&
  !['--full', '--all', '--grouped', '--project', '--filter', '--ids'].some((f) => a.includes(f))
) {
  (await import('./cli/view.mjs')).cmdShowSummary({ log: swept.log });
} else if (command === 'show') {
  (await import('./cli/view.mjs')).cmdShow({ log: swept.log });
} else if (command === 'next') {
  (await import('./cli/run.mjs')).cmdNext();
} else if (command === 'start') {
  (await import('./cli/run.mjs')).cmdStart();
} else if (command === 'set') {
  (await import('./cli/taskEdit.mjs')).cmdSet();
} else if (command === 'cancel') {
  (await import('./cli/taskEdit.mjs')).cmdCancel();
} else if (command === 'edit') {
  (await import('./cli/taskEdit.mjs')).cmdEdit();
} else if (command === 'resolve') {
  (await import('./cli/owner.mjs')).cmdResolve();
} else if (command === 'resolutions') {
  (await import('./cli/owner.mjs')).cmdResolutions();
} else if (command === 'question') {
  (await import('./cli/owner.mjs')).cmdQuestion();
} else if (command === 'away') {
  (await import('./cli/away.mjs')).cmdAway();
} else if (command === 'wait') {
  await (await import('./cli/wait.mjs')).cmdWait();
} else if (command === 'open-codex') {
  await (await import('./cli/codexHost.mjs')).cmdCodex();
} else if (command === 'decide') {
  (await import('./cli/decide.mjs')).cmdDecide();
} else if (command === 'apply') {
  // ---- PERM-APPLY-1: a batch of owner operations in one call (one owner dialog, one changelog group) ----
  (await import('./cli/decide.mjs')).cmdApply();
} else if (command === 'approve') {
  (await import('./cli/owner.mjs')).cmdApprove();
} else if (command === 'forecast') {
  (await import('./cli/cost.mjs')).cmdForecast();
} else if (command === 'schedule') {
  (await import('./cli/schedule.mjs')).cmdSchedule();
} else if (command === 'proposals') {
  (await import('./cli/owner.mjs')).cmdProposals();
} else if (command === 'limit') {
  (await import('./cli/cost.mjs')).cmdLimit();
} else if (command === 'helpers') {
  (await import('./cli/helpers.mjs')).cmdHelpers();
} else if (command === 'guidance') {
  (await import('./cli/helpers.mjs')).cmdGuidance();
} else if (command === 'controls') {
  (await import('./cli/helpers.mjs')).cmdControls();
} else if (command === 'checks') {
  (await import('./cli/checks.mjs')).cmdChecks();
} else if (command === 'inspection') {
  (await import('./cli/inspection.mjs')).cmdInspection();
} else if (command === 'guards' && a[1] === 'prove') {
  (await import('./cli/checks.mjs')).cmdGuardsProve();
} else if (command === 'guards') {
  (await import('./cli/inspection.mjs')).cmdGuards();
} else if (command === 'kickstart') {
  (await import('./cli/kickstart.mjs')).cmdKickstart();
} else if (command === 'gate') {
  (await import('./cli/gate.mjs')).cmdGate();
} else if (command === 'triage') {
  (await import('./cli/triage.mjs')).cmdTriage();
} else if (command === 'compact') {
  (await import('./cli/orchestrator.mjs')).cmdCompact();
} else if (command === 'state') {
  (await import('./cli/view.mjs')).cmdState();
} else if (command === 'diagnose') {
  (await import('./cli/view.mjs')).cmdDiagnose();
} else if (command === 'update') {
  await (await import('./cli/update.mjs')).cmdUpdate();
} else if (command === 'pin-local') {
  (await import('./cli/pinLocal.mjs')).cmdPinLocal();
} else if (command === 'doctor') {
  await (await import('./cli/doctor.mjs')).cmdDoctor();
} else if (command === 'instructions') {
  (await import('./cli/instructions.mjs')).cmdInstructions();
} else if (command === 'machine') {
  (await import('./cli/machine.mjs')).cmdMachine();
} else if (command === 'heavy') {
  await (await import('./cli/heavy.mjs')).cmdHeavy();
} else if (command === 'test') {
  await (await import('./cli/testRun.mjs')).cmdTest();
} else if (command === 'conflicts') {
  (await import('./cli/conflicts.mjs')).cmdConflicts();
} else if (command === 'finding') {
  (await import('./cli/finding.mjs')).cmdFinding();
} else if (command === 'draft-result') {
  (await import('./cli/draftResult.mjs')).cmdDraftResult();
} else if (command === 'xreview') {
  await (await import('./cli/xreview.mjs')).cmdXreview();
} else if (command === 'trackFile') {
  (await import('./cli/run.mjs')).cmdTrackFile();
} else if (command === 'fill') {
  await (await import('./cli/run.mjs')).cmdFill();
} else if (command === 'receive') {
  (await import('./cli/merge.mjs')).cmdReceive();
} else if (command === 'merge') {
  await (await import('./cli/merge.mjs')).cmdMerge();
} else if (command === 'base') {
  (await import('./cli/baseHealth.mjs')).cmdBase();
} else if (command === 'block') {
  (await import('./cli/merge.mjs')).cmdBlock();
} else if (command === 'unlock') {
  (await import('./cli/unlock.mjs')).cmdUnlock();
} else if (command === 'tidy') {
  await (await import('./cli/tidy.mjs')).cmdTidy();
} else if (command === 'archive') {
  (await import('./cli/archive.mjs')).cmdArchive();
} else if (command === 'store') {
  (await import('./cli/store.mjs')).cmdStore();
} else if (command === 'surface') {
  (await import('./cli/surface.mjs')).cmdSurface();
} else if (command === 'catalog') {
  await (await import('./cli/catalog.mjs')).cmdCatalog();
} else if (command === 'direction') {
  (await import('./cli/direction.mjs')).cmdDirection();
} else if (command === 'owner-log') {
  (await import('./cli/ownerLog.mjs')).cmdOwnerLog();
} else if (command === 'settings') {
  (await import('./cli/settings.mjs')).cmdSettings();
} else if (command === 'route') {
  await (await import('./cli/route.mjs')).cmdRoute();
} else if (command === 'types') {
  (await import('./cli/types.mjs')).cmdTypes();
} else if (command === 'share') {
  await (await import('./cli/share.mjs')).cmdShare();
} else if (command === 'private') {
  (await import('./cli/private.mjs')).cmdPrivate();
} else if (command === 'backup' && a[1] === 'restore') {
  await (await import('./cli/backupRestore.mjs')).cmdBackupRestore();
} else if (command === 'backup') {
  await (await import('./cli/backup.mjs')).cmdBackup();
} else if (command === 'secrets') {
  await (await import('./cli/secrets.mjs')).cmdSecrets();
} else if (command === 'unblock') {
  (await import('./cli/merge.mjs')).cmdUnblock();
} else if (command === 'blockers') {
  (await import('./cli/merge.mjs')).cmdBlockers();
} else if (command === 'info') {
  (await import('./cli/view.mjs')).cmdInfo();
} else if (command === 'ask') {
  (await import('./cli/ask.mjs')).cmdAsk();
} else if (command === 'diff') { (await import('./cli/diff.mjs')).cmdDiff();
} else if (command === 'activeOnes') {
  (await import('./cli/view.mjs')).cmdActiveOnes();
} else if (command === 'explain') {
  (await import('./cli/view.mjs')).cmdExplain();
} else if (command === 'next-migr') {
  (await import('./cli/merge.mjs')).cmdNextMigr();
} else if (command === 'migr') {
  (await import('./cli/merge.mjs')).cmdMigr();
} else if (command === 'capacity') {
  (await import('./cli/cost.mjs')).cmdCapacity();
} else if (command === 'cost') {
  (await import('./cli/cost.mjs')).cmdCost();
} else if (command === 'stats') {
  (await import('./cli/cost.mjs')).cmdStats();
} else if (command === 'calibrate') {
  (await import('./cli/cost.mjs')).cmdCalibrate();
} else if (command === 'projects') {
  (await import('./cli/projects.mjs')).cmdProjects();
} else if (command === 'project') {
  (await import('./cli/projects.mjs')).cmdProject();
} else if (command === 'edit-many') {
  (await import('./cli/taskEdit.mjs')).cmdEditMany();
} else if (command === 'pickable') {
  (await import('./cli/run.mjs')).cmdPickable();
} else if (command === 'pick') {
  (await import('./cli/run.mjs')).cmdPick();
} else if (command === 'deliver') {
  (await import('./cli/merge.mjs')).cmdDeliver();
} else if (command === 'release') {
  (await import('./cli/merge.mjs')).cmdRelease();
} else if (command === 'qa') {
  (await import('./cli/owner.mjs')).cmdQa();
} else if (command === 'external') {
  (await import('./cli/external.mjs')).cmdExternal();
} else if (command === 'sync') {
  (await import('./cli/sync.mjs')).cmdSync();
} else if (command === 'rescue') {
  (await import('./cli/rescuePulse.mjs')).cmdRescue();
} else if (command === 'autonomy') {
  (await import('./cli/autonomy.mjs')).cmdAutonomy();
} else if (command === 'sweep') {
  (await import('./cli/sweep.mjs')).cmdSweep();
} else if (command === 'hooks' || command === 'plugins') {
  await (await import('./cli/hooks.mjs')).cmdHooks();
} else if (command === 'idle-ok') {
  (await import('./cli/idleOk.mjs')).cmdIdleOk();
} else if (command === 'pulse-check' && a.includes('--stale')) {
  // STALL-1: the stall watch (read-only stale check, the scheduled stale tick, the printed schedule lines).
  (await import('./cli/stallWatch.mjs')).cmdStallWatch();
} else if (command === 'pulse-check') {
  (await import('./cli/pulseCheck.mjs')).cmdPulseCheck();
} else if (command === 'status') {
  // ---- TOKEN-6: what runs, where it waits and why (gate lanes, wait-mode runs, active tasks), read-only ----
  (await import('./cli/status.mjs')).cmdStatus();
} else if (command === 'since') {
  (await import('./cli/since.mjs')).cmdSince();
} else if (command === 'orchestrator') {
  (await import('./cli/orchestrator.mjs')).cmdOrchestrator();
} else if (command === 'deliveries') {
  (await import('./cli/merge.mjs')).cmdDeliveries();
} else if (command === 'resume' && a.length === 1) {
  // Bare `resume` lifts the queue-wide drain (IN-18); `resume <id> ...` is the fix round or continuation below.
  (await import('./cli/projects.mjs')).cmdResumeQueue();
} else if (command === 'resume') {
  (await import('./cli/run.mjs')).cmdResume();
} else if (command === 'pause') {
  (await import('./cli/projects.mjs')).cmdPause();
} else if (command === 'attempt') {
  (await import('./cli/attempt.mjs')).cmdAttempt();
} else if (command === 'cloud-package') {
  (await import('./cli/cloud.mjs')).cmdCloudPackage();
} else if (command === 'cloud-bundles') {
  (await import('./cli/cloud.mjs')).cmdCloudBundles();
} else if (command === 'cloud') {
  (await import('./cli/cloud.mjs')).cmdCloud();
} else if (command === 'batch') {
  (await import('./cli/batch.mjs')).cmdBatch();
} else if (command === 'fold') {
  await (await import('./cli/fold.mjs')).cmdFold();
} else if (command === 'area') {
  (await import('./cli/projects.mjs')).cmdArea();
} else if (command === 'areas') {
  (await import('./cli/projects.mjs')).cmdAreas();
} else if (command === 'focus') {
  (await import('./cli/projects.mjs')).cmdFocus();
} else if (command === 'park') {
  (await import('./cli/projects.mjs')).cmdPark();
} else if (command === 'continue') {
  (await import('./cli/projects.mjs')).cmdContinue();
} else if (command === 'rank') {
  (await import('./cli/projects.mjs')).cmdRank();
} else if (command === 'bisect') {
  // ravenseat bisect --cmd "<command>": which merge broke the base, in a staging copy (GIT-BISECT-1, cli/bisect.mjs)
  (await import('./cli/bisect.mjs')).cmdBisect();
} else if (command === 'undo' && a[1] && !a[1].startsWith('-')) {
  // ravenseat undo <id>: revert the task's merge (GS-3); bare `undo` is the changelog undo below
  await (await import('./cli/undo.mjs')).cmdUndoMerge();
} else if (command === 'undo') {
  // The changelog undo (cli/taskEdit.mjs cmdUndo), with one line first that points to undo <id> (cli/undo.mjs)
  await (await import('./cli/undo.mjs')).cmdUndoLast();
} else if (command === 'plan') {
  // ---- The plan register (see the top of the file and lib/queuePlan.js) ----
  // A plans.json that does not parse stops with the store's message, not a stack trace (cli/plans.mjs planCommand).
  (await import('./cli/plans.mjs')).planCommand();
} else if (command === 'classify') {
  (await import('./cli/tasks.mjs')).cmdClassify();
} else if (command === 'task-checks') {
  (await import('./cli/tasks.mjs')).cmdTaskChecks();
} else if (command === 'handover') {
  // ---- The ongoing handover note in two parts (rules: lib/queueHandover.js) ----
  (await import('./cli/orchestrator.mjs')).handoverCommand();
} else if (command === 'follow') {
  // ---- The "Follow up" entries (see the top of the file and lib/queueFollow.js) ----
  (await import('./cli/orchestrator.mjs')).followCommand();
} else if (command === 'wiring') {
  // ---- The wiring spec's open items (lib/wiringItems.js) ----
  (await import('./cli/wiring.mjs')).cmdWiring();
} else if (command === 'relay') {
  // ---- RELAY-1: an owner line for a running track, with its round's owner mark (lib/ownerMark.js) ----
  (await import('./cli/relay.mjs')).cmdRelay();
} else if (command === 'review-item') {
  // ---- The reviewers' findings as items on the task (lib/reviewItems.js) ----
  (await import('./cli/reviewItem.mjs')).cmdReviewItem();
} else if (command === 'issues') {
  // ---- GitHub issues, read only and on command (lib/githubIssues.js); `issues report` writes (cli/ghWrite.mjs) ----
  await (await import('./cli/issues.mjs')).cmdIssues();
} else if (command === 'pr' && a[1] === 'follow') {
  // ---- merge.deliver pull-request: what became of each task's open pull request (lib/pullRequest.js) ----
  await (await import('./cli/prFollow.mjs')).cmdPrFollow();
} else if (command === 'pr') {
  // ---- GH-4: one draft pull request per batch, opt-in and asked (lib/ghOutbound.js) ----
  await (await import('./cli/ghWrite.mjs')).cmdPr();
} else if (command === 'release-notes') {
  // ---- GH-5: a release notes draft from the merged tasks; --github --post makes a draft release (lib/releaseNotes.js) ----
  await (await import('./cli/ghWrite.mjs')).cmdReleaseNotes();
} else if (command === 'changelog') {
  // ---- CHANGELOG-CURATE-1: the release step lists flagged changelog fragments and folds or drops each one ----
  (await import('./cli/changelog.mjs')).cmdChangelog();
} else if (command === 'audit') {
  // ---- AU-2: the periodic audit (cli/audit.mjs; the format rules in lib/auditLedger.js) ----
  await (await import('./cli/audit.mjs')).cmdAudit();
} else if (command === 'run' && a[1] === 'stop') {
  // ---- RUN-STOP-1: ravenseat run stop <run-id> [--reason "..."] (cli/runStop.mjs) ----
  await (await import('./cli/runStop.mjs')).cmdRunStopDispatch();
} else if (command === 'run') {
  // ---- SEAM-5: stateless headless tick (ravenseat run --once [--auto-merge] [--json]) ----
  (await import('./cli/runOnce.mjs')).cmdRunOnce();
} else if (command && command !== 'help') {
  // ---- PLUGIN-CMD-1: ravenseat <plugin> <command>. Only here, so a built-in command never reads the plugin list. It ends
  // with the plugin's exit code, and returns when the word is no plugin's name ----
  (await import('./cli/pluginCommand.mjs')).cmdPlugin();
  // A mistyped command: one line with the closest known command (lib/cliHelp.js), same exit code as before.
  const scripts = fs
    .readdirSync(HERE)
    .filter((f) => f.endsWith('.mjs') && !f.startsWith('hook-') && f !== 'ravenseat.mjs')
    .map((f) => f.slice(0, -'.mjs'.length));
  // A word only ravenseat.mjs runs (push-check, board, ...) is named as such instead of "Did you mean" itself (FR-12).
  const HELP = require('./lib/cliHelp.js');
  const ravenseatOnly = [...scripts, ...Object.keys(HELP.ALIASES)].filter((s) => s !== 'queue');
  die(HELP.unknownCommandMessage(command, HELP.knownCommands(scripts), CLI, { scripts: ravenseatOnly }), 1);
} else {
  // No command: every command word with a usage file (usage/index.js), and where the full text is.
  die(require('./usage/index.js').useText(CLI), command ? 1 : 0);
}

// QUEUE-BACKUP-1, after the command's own output. On a host that ends all a command started, pulse-check runs a backup that
// missed two intervals itself (at most 60 s). Then show and pulse-check say what is new about the backup, once. Not in
// --json, not where a pulse's one line is its answer (--until, --hold), and not in a tick nobody reads.
if (command === 'pulse-check' && backupStart?.reason === 'host') startBackup({ inline: true });
if (
  ['show', 'pulse-check'].includes(command) &&
  !['--json', '--stale', '--until', '--hold', '--unhold'].some((f) => a.includes(f)) &&
  process.env.QUEUE_TICK !== 'run-once' &&
  backupOn()
) {
  const B = require('./lib/backup.js');
  if (!B.blockedHere()) for (const line of B.notice({ folder: FOLDER, cli: CLI })) console.log(line);
}
