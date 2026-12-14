// =============================================================
// queueConfig.js: the project settings for the queue system (queue.config.json in the project root).
//
// Everything project specific (the name of the integration branch, the commands that are "gates", an optional
// migration flow, the modules in the plan register, the architecture rules to include in cloud missions, etc.) lives in
// queue.config.json, not in the code. The file is optional: if it is missing, STANDARD below applies. The fields are merged
// recursively (objects field by field, lists and numbers are replaced entirely).
//
// The project root is found like this: two folders above scripts/orchestrator/, and when a script runs from an agent worktree
// (<root>/.claude/worktrees/<name>/...), mainTree is used. QUEUE_ROOT overrides (tests).
// QUEUE_CONFIG overrides the path to the file (tests).
// =============================================================

const fs = require('node:fs');
const path = require('node:path');
const { roots } = require('./projectRoot.js');

/**
 * The modules that can be switched off (`features` in queue.config.json). One line per module: the key and its
 * default. A new switch is one more line here, plus a guard where the module is shown. A dotted key is a part of
 * another module ("plans.legal" is the Legal surface inside Plans) and is only on when its parent is on too.
 */
const FEATURES = Object.freeze({
  plans: true, // the Plans room on the board (the CLI plan register is never switched off: skills use it)
  'plans.legal': false, // the Legal surface in Plans
  'plans.launch': false, // the Launch surface in Plans
  'plans.documents': false, // the Documents and agreements surface in Plans
  'plans.inbox': true, // quick capture in Plans: "+ New plan" and POST /api/plan-capture (P6; it only adds)
  focus: true, // the Focus tab on the board
  statistics: true, // the Statistics tab on the board
  cloud: false, // cloud sessions: the Cloud tab, the cloud filter and detail row, and the cloud commands
  follow: false, // the follow-up entries: the /follow page, the follow commands and their lines in show and pulse
});

/** The default values. Edit them in queue.config.json, not here. */
const STANDARD = Object.freeze({
  // "full" (every feature) or "lite" (the core loop only: init, add with just a title, show, fill, receive, merge; one
  // task type, no small-task guard or batch queue, the short help; owner questions stay). See lib/liteMode.js. A config
  // without the key is full, so existing installs keep working as before; a fresh `ravenseat init` writes "lite" (opt out
  // with `ravenseat init --full`). Switch with `ravenseat mode lite|full`.
  mode: 'full',
  // The project name in texts (mission, agent messages, the board).
  projectName: 'theProject',
  // The integration branch: everything is merged here, and this is what is pushed in batches. Often main or develop.
  baseBranch: 'main',
  // Remote for push and for cloud sessions (origin/<baseBranch>).
  remote: 'origin',
  // Where the queue, the plan register and the logs live (relative to the project root, gitignored).
  dataFolder: 'scripts/.queue',
  // The time log hook-time.mjs writes (usage per agent). Unset in the project's config = <dataFolder>/times.jsonl
  // (IN-5 item 4, resolveOwn), so a moved data folder takes the log with it; an explicit value still wins.
  timeLog: 'scripts/.queue/times.jsonl',
  // Branch prefix for queue tasks: <branchPrefix><id>.
  branchPrefix: 'queue/',
  // Folders (relative to the root) linked into each agent worktree instead of being installed again.
  sharedLinks: ['node_modules'],
  // The gates tracks run before delivery (gates.mjs). Each is a shell command; empty list = no gate.
  gates: {
    quick: [],
    full: [],
    // GL-6 (lib/gateClass.js): the quick gate of one track at receive and merge by its risk class, { U, K, D, D+ }, each
    // a command list like quick. A class with no entry, or {} (the default), runs quick. A track whose diff touches a
    // protected path runs the D+ entry whatever its class. gates --full, the base gate and pre-push never read it.
    byClass: {},
    // RAISE-1 (lib/gateClass.js): the paths that raise a track to the D+ list. null (the default) = the floor plus
    // protectedPaths. A list = the floor plus this list only, for a repo whose protectedPaths covers most of its code
    // (the plugin's own repo). The merge guard still reads protectedPaths; only the gate class reads this.
    raisePaths: null,
    // The fail-fast precheck before the full gate (`gates.mjs --precheck`, lib/gatePrecheck.js): the cheapest checks
    // first, stop at the first red one. A list of commands (or { name, command, files, budgetSec }) where {changed} is
    // the changed files against baseBranch and {file} runs once per file. null = the standard checks the project has
    // (node --check, tsc --noEmit, eslint and related tests on the changed files); [] = no precheck.
    precheck: null,
    precheckBudgetSec: 120, // time budget per check (seconds) when the check does not set budgetSec
    // A known bug that can happen again (lib/knownBugGate.js): 'propose' = a task the owner approves, 'auto' = approved at
    // once (it uses tokens without asking), 'off' = nothing.
    fromKnownBugs: 'propose',
    // IN-10b #54: a GATE line whose file a test in the same delivery tests becomes a recommendation (no task, with the
    // command to propose it anyway) instead of a proposal waiting on you. On: the regression test already guards the
    // place, and a proposal costs your time. false = always propose.
    testCovers: true,
    // Red on base (lib/redOnBase.js): at receive, the track's new or changed test files run on the tip (they must pass)
    // and, with the track's code change taken away, one at a time (at least one must fail: the FAIL_TO_PASS idea). A
    // warning, never a stop. null = off. "<command>" with {files} where the quoted files go (else at the end), e.g.
    // "npx vitest run {files}", or { command, timeoutSec (300), maxFiles (10) }.
    redOnBase: null,
    // A fix needs a red test first (lib/fixTests.js): for a fix task (fixes, a QA or base fix, from a finding, or a GATE
    // line), receive warns in one line when red on base says no-tests or unproven, and the finding log marks the row
    // "fixed without test". true = the strict mode: merge also stops on a fix without a proven red test, and the owner
    // goes past it with `merge --allow-no-test` (logged as no-test-overridden). Off by default: a warning, never a stop.
    redOnBaseStrict: false,
    // The one fix line at receive (lib/fixTests.js receiveLine): true = a fix task whose red on base check proves no
    // test gets the FIX WITHOUT TEST line in place of the plain red on base line. On by default: it costs one line and
    // stops nothing. false = only the plain red on base line. The finding log row keeps its "fixed without test" mark
    // either way (it is data for the repeat count), and the strict mode prints its line even when this is false.
    fixWithoutTestWarning: true,
    // The delta proof before push (DP-1, lib/gateEvidence.js pushProof, `gates.mjs --delta`): only tests and docs changed
    // since a green full run, the changed tests green on the tip. true = accepted; false = a full run on the tip only.
    deltaProof: true,
    // The {base} placeholder in gate commands (base1, gates.mjs baseCommand, lib/deltaClass.js fillBase): in a --quick or
    // --delta run with a base, `<flag> {base}` gets the base sha (40 hex only), so `npx vitest run --changed {base}` runs
    // only the tests the change reaches; --full never. On by default: it acts only on a command the user wrote with
    // {base}, stops nothing and costs no tokens. false = such a command always runs without that part (the whole suite).
    targeted: true,
    // Progress lines in gates.mjs (DP-4): a full run's median of the last green full runs, and one "still running, N min"
    // line a minute while a command runs (per 5 minutes in a track's worktree). false = only the result lines.
    progress: true,
    // The flaky check on a track's gate (lib/trackFlaky.js): a red --quick/--full run in a track's worktree reruns only
    // its red commands once on the same commit (never in the main checkout, never on a dirty tree). Green then is green
    // with `flaky` (a flakyGate row, and at receive a finding); red twice is red. false = no rerun.
    flakyRerun: true,
    // The file rerun of a red full run (rf1, lib/trackFlaky.js filePlan): only the failing test files run once more on
    // the same commit, also in the main checkout, in place of the command rerun; green then is flaky-green with the files
    // named (push-check's FLAKY line, a finding per file). On by default (owner 06.12): it stops nothing and costs no
    // tokens. false = a red full run stays red. flakyRerunMaxFiles: above this many red files, no rerun (the red stands).
    flakyRerunFiles: true,
    flakyRerunMaxFiles: 10,
    // Stop a --full run at its first red command (lib/gateRun.js): the later commands are not started, the run is red
    // and no file rerun can turn it green. Off by default (every command runs, as before); true = stop at the first red.
    failFast: false,
    quarantine: 'off', // FLAKY-Q (lib/quarantine.js): 'report' = a red only in test files listed in <dataFolder>/quarantine.json (reason, added_by, expires) is green with a note, an RPC-timeout-only vitest red is a load note; expired entries count as red. 'off' = today's behaviour.
    // "The gate cannot run" (lib/gateBroken.js): a red quick gate at receive whose own first program is missing here,
    // and the same on the base, gives one owner question tied to the gates setup hash instead of a fix round. On by
    // default: it only replaces a round that cannot help. false = a fix round as before.
    brokenVerdict: true,
    // The time budget (seconds) for the whole list when a track runs its own gates (`ravenseat gates --quick|--full` in
    // its worktree, without --timeout-sec): a gate over it is red. null = baseGate.timeoutSec (900), 0 = no budget.
    // receive and merge pass baseGate.timeoutSec themselves; the main checkout has no budget unless one is passed.
    timeoutSec: null,
    dynamicBudget: true, budgetCeilingSec: 5400, // GT-1 (lib/gateBudget.js): a --quick command's budget from its pick, between its own budget and this ceiling; false = the fixed budget.
    noProgressMin: 10, // GATE-WD: a gate step with no output for this many minutes is stopped as STALLED (not completed, not red) and the slot freed; 0 = off.
    // Where the full gate runs (lib/gateClean.js, GOS-1): 'worktree' = in place, as always; 'clean' = the runs in
    // clean.kinds run in a fresh copy of the exact commit under <dataFolder>/clean-gate. Off by default: clean can stop
    // work (a project whose tests need an ignored local file is red there until clean.include lists it). About 2 s
    // more per full gate with linked dependencies (measured 2026-11-20).
    runner: 'worktree',
    // The clean copy. dependencies: 'link' (sharedLinks as links, ~2 s), 'install' (frozen install from the lockfile,
    // 25 to 60 s, runs postinstall scripts) or 'auto' (install only when the lockfile differs from the linked folder's).
    // copy: 'worktree' (git worktree add --detach, keeps .git) or 'archive' (git archive, no .git). include: ignored
    // files copied in (an .env.test; never a key file or an env file that may hold real keys). kinds: which runs use
    // it: 'full' (receive's run on the delivered tip), 'base' (the merge commit), 'push' (the main checkout's full run).
    // keepOnRed: keep a red run's copy for inspection. sweepAfterHours: old copies of dead runs are removed after this.
    clean: { dependencies: 'link', copy: 'worktree', include: [], kinds: ['full'], keepOnRed: false, sweepAfterHours: 1 },
  },
  // Whose gate evidence receive and merge rely on (lib/gateEvidence.js, lib/ownerLog.js, owner decision B2).
  // mode: "own" = receive and merge run the gates themselves (a run already recorded on the same tip and setup is
  // reused, never run twice) and confirm the owner rows a task relies on (owner answers, edits, approvals) against the
  // owner log; "external" = as own, and a green run of the GitHub checks named in `external` on exactly the same commit
  // counts as the full gate (read with gh); "off" = receive and merge take the track's word (RESULT gates=OK) and owner
  // rows are not checked. external: the check names (workflow or job names) that count; [] = none counts.
  // A project with empty gates.quick and gates.full runs nothing under own anyway; off then only drops the owner row check.
  gateEvidence: { mode: 'own', external: [] },
  // The owner row check alone (lib/ownerLog.js, cli/merge/evidence.mjs): true = receive and merge stop on an owner row
  // the owner log does not know; false = no check, the gates still run. gateEvidence.mode off also skips it. A weakened guard.
  ownerLog: { check: true },
  // The done command (task field `done_when`, lib/doneCheck.js): `receive` and `merge` run it in the track's worktree.
  // timeoutSec = the time budget per run (a run over it is red); tailLines = how many of the last output lines are kept
  // for the fix brief (only the tail, so a secret printed early in a long run is not copied around).
  // enabled false = the done command runs nowhere (a weakened guard); receive and merge say so in one line.
  doneCheck: { enabled: true, timeoutSec: 600, tailLines: 40 },
  tests: { runFiles: null }, // PERM-2: the shell line ravenseat test runs on named test files ({files}), e.g. "npx vitest run {files}"; null = not set
  // The base gate (lib/baseHealth.js): after `ravenseat merge` the base branch's new tip is checked in the main checkout and the
  // verdict recorded per tip; a red base stops further merges until a fix task makes it green. enabled: "auto" (on when
  // there are commands), true or false. commands: null = the quick gates (then the merge step's own gates run is the
  // check, nothing runs twice), or a list (e.g. the full gate) run after the quick gates. timeoutSec = the budget for
  // the whole list; tailLines = the output lines kept for the fix task (null = doneCheck.tailLines). flakyRerun: a red
  // check reruns only the failed commands once on the same sha first; green then is "flaky" (a finding, no freeze).
  baseGate: { enabled: 'auto', commands: null, timeoutSec: 900, tailLines: null, flakyRerun: true },
  // The wait mode for long calls (lib/waitMode.js): `ravenseat gates`, `receive` and `merge` block for at most blockSec
  // seconds (default 280, under the 5 minute prompt cache; at most 590, the Bash tool's limit is 600 s). A run not done by
  // then goes on detached, and the call prints one RUNNING line with the next command (`<command> --wait <id>`) and the
  // Bash timeout for it. 0 = off (the call blocks until done, as before). QUEUE_WAIT=off turns it off for one call.
  wait: { blockSec: 280 },
  // Hidden windows below detached runs on Windows (lib/hideWindows.cjs): the wait mode, gates, the tree guard and the
  // update check pass a preload on through NODE_OPTIONS, so their git, cmd and npm calls open no console window each.
  // false = windows show as before. RAVENSEAT_HIDE_WINDOWS=off does the same for one shell. Other platforms: no effect.
  windows: { hideConsoles: true },
  // The inspection queue (lib/inspection.js, `ravenseat inspection`): the same failure signature (lib/failureSignature.js)
  // in at least minRepeats incidents within windowDays days becomes ONE proposal to build a guard. mode on or off.
  // registryFile = the tracked guard registry (lib/guardRegistry.js), relative to the project root.
  // The default path comes from the storage register (lib/store/families.js, family 'guards').
  inspection: { mode: 'on', minRepeats: 2, windowDays: 30, registryFile: require('./store/families.js').family('guards').file },
  // The repeat count on class and area over the finding log (lib/findingRepeats.js, step 7 of the finding format).
  // repeats: the count itself (plain JS, no output of its own). windowDays, areaRepeats, projectRepeats: due at 2
  // incidents in one area or 3 across the project within 90 days (an untested fix weighs twice). guardFailedMarker:
  // a class back where a guard for it was in place lights the red marker on the Checks tab (owner decision 8: always).
  // proposals: a due class and area becomes a proposed gate task, under the cap shared with the inspection queue and
  // the gate lines (lib/knownBugGate.js sharedProposals). Off by default (lib/optInChecks.js): it asks for the owner's time.
  // dbProbes: the database probe recipes on the Checks tab (only with a local database found). Off by default.
  // recipeDamping: a recipe seldom accepted (below recipeMinAccepted percent after recipeMinProposals decided proposals,
  // recipeMinProposalsDb for a database recipe) is listed but no longer offered (lib/recipePrecision.js). On by default.
  // quickGateCard, ciParityLift, idleGuardDays: CI parity for a built gate guard (lib/quickGate.js, 0i step 9b). The card
  // offers to add a guard's command to gates.quick (the write takes the owner's click and only adds), the lift puts the
  // CI cards first when a guard's kind is not run in CI, and the INFO line names a gate guard with 0 runs after
  // idleGuardDays (0 is off). All on: none of them stops work or runs a command. The old switch idleGuardInfo is no key
  // here any more, but false in a file still turns the line off (resolveOwn, lib/findingRepeats.js LEGACY).
  // fixtureCheck (GF-4): one doctor INFO row for active gate guards with no red fixture file (guards fixture <id> <path>).
  // On: existence only, 0 tokens, never runs a fixture or stops anything. false = no row.
  learning: {
    repeats: true,
    windowDays: 90,
    areaRepeats: 2,
    projectRepeats: 3,
    guardFailedMarker: true,
    proposals: false,
    dbProbes: false,
    recipeDamping: true,
    recipeMinProposals: 5,
    recipeMinProposalsDb: 10,
    recipeMinAccepted: 30,
    quickGateCard: true,
    ciParityLift: true,
    idleGuardDays: 7,
    fixtureCheck: true,
    // packageSuggestAt (tc1): a doctor INFO line for a package agents asked for with npx this many times in 7 days
    // (guardLog npx-unknown rows). 3: a habit, not a one-off. 0 = off. Never installs anything.
    packageSuggestAt: 3,
  },
  // The batch push threshold (lib/pushBatch.js; `ravenseat push-check`, the push guard, the board). Every push of baseBranch
  // runs the whole CI, so pushes come in batches of MERGED TASKS (merges through ravenseat merge not yet on <remote>).
  // mode: "owner" = the orchestrator never pushes on its own, only on the owner's word; "threshold" = it may push by
  // itself when push-check says READY or LARGE (never BLOCKED). minTasks: the batch is ready at this many merged tasks
  // (0 = no lower limit); a plain push below it gets a confirmation dialog in both modes. warnTasks: from this many,
  // push-check says LARGE (a warning, never a block: a big batch makes a red CI harder to bisect; 0 = off).
  // maxAgeHours: when set, the oldest unpushed work older than this makes the batch ready below minTasks.
  // ciWatch: "off" (default) or "github": the optional CI watch after a batch push
  // (`ravenseat push-check --watch-ci <sha>`, lib/ciWatch.js, needs gh): polls the runs every ciWatchIntervalSec, gives up
  // after ciWatchTimeoutMin (exit 10). Local gates stay the rule; this is a safety net.
  // allowBranches: branches the main session may push besides baseBranch, for pull request flows ("feat/*"; * is any text).
  // Queue agents never push, and a delete stays denied. A forced push of such a branch asks first; of the base, never. The
  // secret scan runs on these too.
  // controlsWarning: a plain push asks when the project has no CI config or no gates (lib/controls.js); false = no question.
  // ownerAsk: in mode "owner" every plain push of baseBranch by the main session asks (lib/pushBatch.js ownerQuestion),
  // a deny in the permission modes dontAsk and bypassPermissions; false = only the batch questions (a weakened guard).
  // pr (GH-4, cli/ghWrite.mjs): "draft" lets `ravenseat pr` open one draft pull request per batch from the branch
  // ravenseat/batch-<date> (which must be in allowBranches; the main session pushes it through the push guard as any
  // other branch). "off" = the command refuses. Off by default: it sends data out. A separate key, not a push.mode value,
  // so the push guard's reading of push.mode does not change.
  // heldLine (IN-20 FL-4): in mode owner, merge and the pulse print "N commits held on <base>, not pushed" once per
  // new tip. A line, never a question; it stops nothing and costs no tokens beyond it, so it is on.
  // nextStep (FEEDBACK #68, lib/pushBatch.js nextStep): push-check prints one "Next:" line after BLOCKED by only a missing
  // full gate (the gate command, pushes nothing) or NOT YET (the owner's word overrides minTasks). A line, never a run or a
  // push; it stops nothing, so it is on.
  // ciProof (DP-5, lib/gateEvidence.js pushProof): true lets a green CI run of every workflow in ciProofWorkflows on
  // exactly the tip count as the full gate in push-check and the push guard (one gh call, never a wait). Off by
  // default: it trusts the remote CI setup in place of the local full gate, so turning it on needs the confirmation.
  push: { mode: 'owner', minTasks: 10, warnTasks: 50, maxAgeHours: null, ciWatch: 'off', ciWatchIntervalSec: 60, ciWatchTimeoutMin: 90, ciRedBlocksMerge: false, controlsWarning: true, ownerAsk: true, allowBranches: [], pr: 'off', irreversible: 'deny', unreadAsk: 'ask', fullGateAsk: true, verdictAsk: true, tagAsk: true, otherBranches: 'ask', heldLine: true, nextStep: true, ciProof: false, ciProofWorkflows: [] },
  // The branch that goes live (production). null = unknown. `ravenseat doctor` warns when it is the same as baseBranch: every
  // batch push would then go straight to production. Nothing else reads it yet.
  productionBranch: null,
  // Commands that deploy (e.g. "vercel --prod", "fly deploy"). The push guard ASKS before any command that starts with
  // one of them, from an agent or the main session (a simple prefix match after env prefixes; never complete, so keep
  // production credentials out of the shell too). Empty = off.
  deployCommands: [],
  // The secret precheck before a plain push of baseBranch from the main session (lib/secretScan.js): the added lines of
  // what the push sends are scanned (gitleaks when it is on PATH, else built-in patterns) and a hit gets a confirmation
  // dialog naming file:line, never the value. maxBytes: a larger diff is not scanned, and the push asks. timeoutMs: per git or
  // gitleaks call. Fails open. atReceive: `ravenseat receive` scans the track's own commits (<baseBranch>..<branch>) the same
  // way; a hit opens the block secret-found (file:line and the rule, never the value) and `merge` refuses until a clean
  // receive or `merge --allow-secret` (owner and orchestrator, logged). An incomplete scan only warns.
  // allowlist: `ravenseat doctor` looks for keys in the commands Claude Code has approved (lib/allowlistSecrets.js).
  // atReceive and allowlist are OFF by default (owner decision 2026-11-15: a new check is opt-in): setup tips about each
  // once, the Checks tab has a "Turn on" card, and doctor shows one INFO line while it is off (lib/optInChecks.js).
  // historyDepth: the commits `ravenseat secrets scan --history` reads (lib/repoSecretScan.js); rescanDays: doctor suggests
  // a new scan when the last one is older (0 = no reminder). The scan itself runs only on the owner's command.
  // testPrefix (IN-11): at receive, a hit whose value starts with it in a test path is a test fake, logged, and does not
  // stop the merge (lib/secretScan.js isTestFake). On by default, the owner's choice: it removes a stop that needed the
  // owner each time, passes only this prefix in test paths (never a provider key behind it), and logs each pass. "" = off.
  secretScan: { enabled: true, maxBytes: 2_000_000, timeoutMs: 3000, atReceive: false, allowlist: false, historyDepth: 200, rescanDays: 14, testPrefix: 'fake-' },
  // The owner mark (lib/ownerMark.js, roadmap 0æ N4): a token new for each mission on the owner's words in it, and a
  // Suspicious content line at receive for a report that claims owner approval without it. A warning, never a stop.
  injection: { ownerMark: true },
  // enabled: `ravenseat doctor` checks that the project's OWN .gitignore (the global one switched off) ignores what
  // Ravenseat keeps local, and that git tracks none of it. Off by default like the two above (lib/optInChecks.js).
  gitignoreCheck: { enabled: false },
  // enabled: `ravenseat doctor` names the broad rules in the tracked .claude/settings.json (lib/broadPermissions.js).
  // Off by default (lib/optInChecks.js).
  permissionsCheck: { enabled: false },
  // localOnly: a database probe gate (pg_prove, supabase test db, sqlx test) runs only against a local database
  // (lib/dbGuard.js); otherwise gates.mjs and the base gate refuse it. Off by default (lib/optInChecks.js).
  dbGuard: { localOnly: false },
  // The queue's files in git (lib/queueShare.js, H3). Off by default: the whole data folder is ignored. On (only through
  // `ravenseat share on`, which explains what becomes visible and needs --yes): only the files in include may be tracked;
  // setup writes <dataFolder>/* with !<dataFolder>/<file> per file. Some files can never be shared (the time log,
  // missions, reports, transcript extracts, the owner's answers, locks, evidence, the board key, setup-tips.json).
  // publicOk: the owner confirmed sharing in a public repo or one of unknown visibility (share on --public-ok); without
  // it the push guard refuses while the repo is not known to be private (lib/repoVisibility.js, cached 24 h).
  share: { queueData: false, include: ['queue.json', 'plans.json'], publicOk: false, trackingGuard: 'stop' },
  // The project's own private folders and files (lib/privatePaths.js, H4): "docs/notes/" or { "path": "...", "read": false }.
  // One list for the .gitignore (setup), the push and merge guard (a commit that tracks something under one is refused),
  // the read guard (read: false: the queue's agents may not read there) and cloudHidden. An empty list is off.
  privatePaths: [],
  // `ravenseat doctor` warns about tracked files larger than this (MB).
  largeFileMb: 5,
  // The size of Claude's instructions (lib/instructionSize.js): what Claude Code loads at the start of every session, track
  // and subagent (CLAUDE.md files, rules without paths:, their imports, ~/.claude/CLAUDE.md). mode 'warn' = a doctor row,
  // a Checks suggestion and one chat message when an always-loaded file has more than maxLines lines (200, the target in
  // Claude Code's memory docs) or the whole set more than maxChars characters (40,000, where Claude Code's own start-up
  // warning fires). 'off' = none of it. Advice, not a guard; quiet guidance hides the advice too.
  instructionSize: { mode: 'warn', maxLines: 200, maxChars: 40000 },
  // Attempts (lib/logic/attempt.js): how long, in minutes, a reservation with no start row counts as live. After that it
  // reads as expired and the next start takes a new attempt. A reservation never blocks a start either way.
  attempts: { reservationTtlMin: 30 },
  // The check of git hooks and executing git config against the accepted baseline (lib/gitSurfaceBaseline.js): "stop" = a
  // difference stops receive, merge and the push check until the owner decides; "warn" = the same text as a warning, nothing
  // stops; "off" = no comparison. For a repository where hook tools or git settings change often enough to be friction.
  // Not set: "warn" in lite mode, "stop" in full (config() below). A value in the file always wins.
  gitSurface: 'stop',
  // A task that changes a dependency file it does not own (package.json, package-lock.json, pyproject.toml, Cargo.toml,
  // requirements*.txt, go.mod, Gemfile, pom.xml, build.gradle(.kts), composer.json):
  // "stop" = the merge guard stops it like any protected path; "warn" = a warning, and the merge goes on. Not set: "warn"
  // in lite mode, "stop" in full. The floor (CORE_PROTECTED in lib/mergeGuard.js) never softens.
  dependencyFiles: 'stop',
  // Git identity: the addresses the identity guard accepts although they look like a test identity (user@example.com).
  // Exact, not case sensitive. A missing identity is always refused.
  identity: { allow: [] },
  // GIT-SIGN-1 (lib/commitSign.js): trailers = "Token: value" lines (e.g. "Signed-off-by: Name <mail>") added to
  // ravenseat's merge commits; signTimeoutSec = the time limit of a ravenseat commit when commit.gpgsign is on (5..600).
  commits: { trailers: [], signTimeoutSec: 60 },
  // The fix-round cap per task (`resume --reason fix`, also the one receive starts after a red done command). At the cap
  // the task becomes an owner question instead of another round. The task field `max_fix_rounds` overrides it.
  // null (settings set maxFixRounds none) = no cap: the queue never asks (lib/doneCheck.js maxFixRoundsFor).
  maxFixRounds: 3,
  // The fix-round plateau (lib/fixPlateau.js): before a fix round, the owner is asked when the previous fix round
  // committed nothing or the check fails the same way as before it. false = off (only the cap stops the rounds).
  fixPlateau: true,
  // A fix round as a continuation (lib/fixRound.js): `resume --reason fix` tells the orchestrator to send the fix list to
  // the agent that delivered (SendMessage) instead of starting a new one, when that agent stopped at most
  // continueWithinMin minutes ago (its prompt cache is still warm; 0 = always a new agent) and its context at the last
  // stop is at most continueMaxContextK thousand tokens (0 = no cap). Otherwise a new agent with a short fix mission.
  fixRound: { continueWithinMin: 60, continueMaxContextK: 200 },
  // IN-16: `resume <id>` of an attempt whose agent is gone (quiet for limits.silentMin and its session over) ends that
  // attempt instead of refusing, and with saveUncommitted first commits the work the agent left uncommitted in its
  // worktree as one WIP commit on the branch (pathspec, never ignored files). On: otherwise that work is stranded.
  resume: { saveUncommitted: true },
  // Evidence snapshot when a track turns SILENT (lib/silentSnapshot.js, roadmap 0y Y4): one local, redacted, capped
  // file per silence in <dataFolder>/silent-snapshots/, the newest `keep` kept. It never stops work, so it is on.
  silentSnapshot: { enabled: true, keep: 20, maxKB: 64 },
  stuck: { delivered: true, unverified: true, ciGreen: true, fixFirst: true, silent: true, partialGates: true, staleReview: true, lostWaiter: true, stuckRun: true, pickedLong: true, cancelledDep: true, pulseStale: true, receiveAfterMin: 15, reviewDays: 3, runQuietMin: 15, pickedHours: 24, everyMin: 5, pulseEveryMin: 30, onceDays: 7, reviewIdleMin: 60 },
  // Read ownership (task field reads, lib/logic/conflicts.js): a task that reads a file an active task changes, or
  // that would change a file an active task reads. "wait" = it waits until the other is done; "warn" = it starts, and
  // start, fill, explain and the mission name the overlap. Two readers never block each other.
  reads: { mode: 'wait' },
  // The fingerprint of the owner's own Claude setup (lib/claudeFingerprint.js): start records hashes of ~/.claude's
  // settings, agents, commands, skills, hooks and plugin manifests; receive warns (CLAUDE SETUP CHANGED) when one
  // changed while the track ran. Only hashes are stored. false = off.
  claudeFingerprint: true,
  // The main tree's control files (lib/controlFiles.js): queue.config.json, .claude/ (not .claude/worktrees/),
  // CLAUDE*.md, .git/hooks/, .git/config and the plugin's own scripts. guard: a queue agent's Write, Edit or shell write
  // there is denied (the main session is not affected). fingerprint: fill and start record a short hash per file and
  // receive warns (CONTROL FILES CHANGED) about a change git does not explain. Turning either off is a weakened guard.
  controlFiles: { guard: true, fingerprint: true },
  // The guards' own decisions (lib/guardLog.js): every deny and ask from the push, write and read guard is one row in the
  // time log (guard, rule, agent type, task, never the command). doctor and the board count them per track. false =
  // no such rows (a weakened guard: the decisions can no longer be seen afterwards).
  guardLog: { enabled: true },
  // A guarded agent reading secrets in a shell command (lib/secretReads.js, roadmap 1c SEC-T): cat/type/Get-Content/
  // head/tail/less of .env* or *.pem/*.key, printenv, env or set with no arguments, Get-ChildItem env:. "log" = allowed,
  // one row in the time log (rule only, never the command), shown on the Checks tab. "block" = denied, with the hint to
  // reference the variable instead. "off" = nothing. Block is not the default because it can stop work.
  // onHookFailure (lib/hookFailure.js, C2): "block" = Claude Code refuses the call when the push or write guard process
  // itself fails (onFailure "block" on those two hooks); "allow" = the call runs ("continue"). Block is the default by
  // owner exception (23.11): since v2.1.329 a call from Code Mode runs after a hook failure, so a broken guard would
  // guard nothing. Setup writes it into a vendored install; the plugin's hooks.json always blocks.
  // unreadCommand (MC-3): a program only known at run time ($x$y as the command word) with no push word left. 'agents'
  // (owner decision 02.12.2026) denies it for queue agents only; 'all' also asks in the main session; 'off'.
  // stateFiles (lib/writeGuard.js): a queue agent's Write/Edit on the queue's state files (queue.json, gate-evidence.json,
  // base-health.json ...) is denied. false = let through, a weakened guard; queue.config.json stays closed (controlFiles.guard).
  // askRepeatHint (FL-9, lib/guardLog.js askHint): the Nth ask of the same pattern (guard, rule, command shape) in one
  // session gets one line with the smallest fix (an allow rule shown, never written, or "queue a fix"). 0 = off. On (3)
  // because it only adds a line to an ask that already happens, costs no tokens and allows nothing.
  // agentPackages (tc1, lib/pushGuard.js agentPackagesOf): npm names a guarded agent may npx although the project does
  // not have them. [] so every package an agent fetches is one the project chose.
  guards: { secretReads: 'log', onHookFailure: 'block', unreadCommand: 'agents', stateFiles: true, agentNetwork: 'deny', askRepeatHint: 3, agentPackages: [] },
  // The values of the project's own .env files (main tree; never .env.example and the like) removed as literals from
  // everything Ravenseat stores from transcripts and commands (lib/secretLiterals.js, SP-1): held in memory only. It
  // only removes text, stops nothing, so it is on. false = the pattern redaction alone (a weakened setting).
  redact: { envValues: true },
  // The main session's overrides (lib/approvalAsk.js): ask, Claude Code's own permission dialog, before a merge with
  // --allow-* or --force*, --i-understand, --by owner, surface/owner-log accept, helpers approve, a call to the board's
  // API and a direct write of a main tree control file. A deny in dontAsk and bypassPermissions. false = no question
  // (ASK-OFF, owner 10.12: false is the default; true asks. Off from on asks for --i-understand, the default is never weakened).
  approvals: { ask: false, mode: 'ask' },
  // Which agent types the agent guards (push, network, queue CLI, the write guard) apply to (lib/agentGuard.js, owner
  // decision B3; Q-U2, owner 12.12): the queue's own types (track, track-d, the shipped agents, the reviewers and
  // helpers) are always guarded. enabled false (default since Q-U2): only those, so the user's own subagents (Explore,
  // general-purpose, custom) work like the main session. true: every subagent (B3, the default until 12.12). except:
  // with true, agent types left out ("general-purpose", "myplugin:helper"; no case), a weakened guard (doctor names it).
  agentGuard: { enabled: false, except: [], queueRules: true },
  // The git pre-push hook that stops a push from a track's worktree even when the text guard never saw the command (a
  // script the agent ran; lib/agentPushBlock.js, owner decision B1). Installed by fill, start, resume and prepare-track
  // in front of any pre-push already there (husky, lefthook, your own), and removed again when this is false.
  agentPushBlock: { enabled: true },
  // Permission prompts (PERM-3, plans/orchestrator-permissions-2026-12-07.md section 8): the allow and ask rules Ravenseat
  // is to keep in .claude/settings.local.json, a master switch and six groups. Stored per person (queue.json wins, owner
  // answer Q1 of 07.12); these are the defaults. Nothing reads them yet (PERM-4 and on), and no rule is written before
  // the owner runs `ravenseat setup --settings` once. tests is off: test commands run the project's own code.
  permissions: {
    enabled: true,
    queueRead: true,
    queueWork: true,
    gitLocal: true,
    folders: true,
    checkpoints: true,
    tests: false,
  },
  // A path in a task's shared_patch (full task format) against another active task's owned_files (owner decision B4,
  // review G3): true = they collide like two owned_files, so the start rules (lib/logic/conflicts.js) keep the second
  // task waiting and the merge's ownership check (lib/mergeGuard.js foreignOwners) stops a patch of a file another
  // active task owns. false = as before: shared_patch is compared only with shared_patch, and a task's own shared_patch
  // covers the path at merge. Turning it off is a weakened guard (doctor names it).
  // foreignStop: a merge that changes a file another active task owns: "stop" (exit 4 until --allow-guard) or "warn"
  // (a WARNING block in the merge output, merge-track.mjs). Warn is a weakened guard.
  ownership: { sharedPatchCollides: true, foreignStop: 'stop' },
  // Merge on a PARTIAL delivery (cli/merge/mergeChecks.mjs): partialStop true = stop until a finished receive or
  // --allow-partial; false = merge with a WARNING, the task stays in review. Turning it off is a weakened guard.
  // autoAgreed (AUTO-MERGE-1, lib/autoAgreed.js; owner 11.12 "only push is sacred"): true = an agreed task's PARTIAL
  // delivery merges as partial-auto (partialStop then holds only tasks that are not agreed), a track's own test files
  // and the files its mission names are granted at --add-files, and a track's technical question is refused (decide
  // it). false = today's stop, owner grants and questions. Push is never affected. Not a weakened guard either way.
  // merge.hooks (SEAM-4, lib/mergeHooks.js): optional argv-only commands at named merge steps (preGate, postGate,
  // postPush) with bounded timeoutSec (1..300, default 60). Exit 0 pass, 2 hold (opens owner question), other fail.
  merge: { autoBatch: 0, maxTracks: 0, partialStop: true, autoAgreed: true, hooks: { preGate: null, postGate: null, postPush: null, timeoutSec: 60 } },
  // The merge guard's protected path stop (lib/mergeGuard.js assessGuard): mode "stop" = exit 4 until --allow-guard;
  // "warn" = a WARNING block and the merge goes on. The floor (CORE_PROTECTED) and migrations stop in both. A weakened guard.
  mergeGuard: { mode: 'stop' },
  // A task that owns a file uncommitted in the main tree (cli/run.mjs): uncommittedCheck true = next and fill skip it and
  // start refuses it (only --force); false = git status is not read for this. Not a guard.
  start: { uncommittedCheck: true },
  // Shared config blocks parallel tracks break each other on (routes, registries, DI, i18n, feature flags), with the
  // protectedPaths rules. No task owns one; an agreed change goes in the task field hotspot_patch (one task at a time),
  // otherwise the track writes a wiring spec and the orchestrator makes the change. The merge guard stops an unagreed
  // change (lib/hotspots.js). Empty = off.
  hotspots: [],
  // The wiring spec as open items (lib/wiringItems.js): `receive` records each `WIRE <file> | <what>` line of the track's
  // report on the task, and `set <id> done` and the done step of `merge` refuse while one is open (`ravenseat wiring
  // <task> <item> --commit <sha>` or `--reject "<reason>"` closes it). stop false = done passes with open items and says
  // so; turning it off is a weakened guard (doctor names it).
  wiring: { stop: true },
  // The reviewers' findings as items on the task (lib/reviewItems.js): merge and `resume --reason fix` record each
  // finding of a FINDINGS line as `<reviewer>#<round>:<code>`, and done (set done, the done step of merge) refuses while
  // one is open (`ravenseat review-item <task> <item> --commit|--done|--task|--batch|--reject`). stop false = done passes and
  // says so. Lite turns it off unless the file sets it, since a first try should not meet a new hard stop.
  // deltaClose (IN-10 #41): a review after a fix round with H=0 and M=0 closes that reviewer's earlier H and M items as
  // "fixed <tip>"; false leaves them for review-item --commit.
  // ownFiles (IN-10b #48): a task that review items are placed in owns their files; a file another active task owns
  // is named instead. false leaves owned_files as they were.
  reviewItems: { stop: true, deltaClose: true, ownFiles: true },
  fold: { auto: false }, // FOLD-3 (lib/logic/foldWire.js): fold at add and at fill, deferred LOWs ride a fix round; off by default
  // Optional migration flow (e.g. database migrations that must be numbered and pushed after merge).
  // With folder = null everything to do with migrations is turned off (no number blocks, no push in merge).
  migrations: {
    folder: null, // e.g. "db/migrations"
    filePattern: '^(\\d+)_.*\\.sql$', // first group = the number
    blockSize: 10, // numbers per task that touches migrations
    pushCommand: null, // e.g. "npm run db:migrate"; null = merge never pushes
    pushTimeoutSec: 300, // LH-7: the migration push in merge is stopped after this many seconds; the merge stays resumable
    // Optional guard: the file that says which environment is linked, and the values it is allowed to push to.
    environmentFile: null,
    allowedEnvironment: [],
  },
  // Architecture rules written into cloud missions and the mission text (short lines, the project's own).
  architectureRules: [],
  // The areas of the product in the plan register. Created with `ravenseat plan areas` (old name: plan modules).
  // Projects with no area need no entry here: they form the built-in `without-area` group (IN-8, finding #24).
  areas: [{ oid: 'example', title: 'Example', description: 'Example area, give it a new name or delete it' }],
  // Suggested area per project id (used by `plan areas --link`).
  projectAreaSuggestion: {},
  // The old names of the two keys above (IN-8, finding #25: the config said module, the CLI said area). Still read when
  // the file has no `areas` / `projectAreaSuggestion` (resolveOwn); doctor names the new key in one INFO row.
  modules: null,
  projectModuleSuggestion: null,
  // Optional path to a script that backs up the plan register (`queue.mjs plan backup`).
  planBackup: null,
  // The document register: optional list of vendors/subprocessors checked against documents.
  // One element in vendors: { id, name, word?, documents?: (path | { doc, section?, where? })[] }. Empty = off.
  documents: {
    vendors: [],
    secretsManifest: null, // file listing the vendors actually in use; null = no filtering
    vendorSwitches: [], // planned switches: { out, in, planEntry?, text? }
  },
  // The folders the plan register looks for documents in (unregistered documents, the read view, the index).
  documentFolders: ['docs'],
  // The document index make-index.mjs maintains; null turns the index off.
  indexFile: 'docs/INDEX.md',
  // The priority rules in the plan register. null = the generic default rules (`queue.mjs plan rules`).
  priorityRules: null,
  // The fixed reviewer agents run per class after `queue.mjs receive` (always, not switches).
  reviewers: { K: [], U: [], D: ['reviewer'], 'D+': ['reviewer', 'reviewer-security'] },
  // Review signals (lib/reviewSignals.js): what a diff ADDS lifts a reviewer in on top of the class (built-ins auth,
  // secret, url-from-data, html-sink lift reviewer-security). Per signal: enabled, reviewer, paths and words (added to a
  // built-in). Empty = the built-ins as they are. loosening (IN-19) is listed so its switch has a default and a row: on,
  // it costs one security review only when a gate, check or guard is made less strict.
  // requireFindings: merge stops when a chosen reviewer for the class has no FINDINGS line after the review package,
  // or when one reports H>0. The owner overrides with `merge --allow-unreviewed` (logged as unreviewed-overridden).
  // catchableBy (GF-3): the reviewer prompts get one line asking for `catchable_by` on each H and M finding. Off: it
  // costs a few tokens per finding in every reviewer answer, so the owner opts in (it feeds learning.proposals, XR-3).
  review: { signals: { loosening: { enabled: true } }, packs: [], requireFindings: true, catchableBy: false },
  // Model per agent: agent name (track, track-d, reviewer, reviewer-docs, a helper ...) -> "opus", "sonnet", "haiku"
  // or "fable". Empty (default) = the model in each agent's own file. A set model is printed on the start lines
  // (fill, start, resume, receive) as `model=<m>`, and the orchestrator passes it to the Agent tool, which overrides
  // the agent file. Example: { "reviewer-docs": "sonnet", "reviewer-gap": "sonnet" }.
  models: {},
  // The list prices for the cost measurement (lib/timeCost.js PRICE_TABLE, per model family). null = the table. An
  // override: { "<model id or part of it>": { input, output, cache_read, cache_5m?, cache_1h? } } in USD per MTok; the
  // cache write prices default to 1.25x and 2x the input price. Example: { "opus-4-1": { input: 15, output: 75, cache_read: 1.5 } }.
  prices: null,
  // The transcript metrics in the time log (hook-time.mjs): idleGapMin = a gap longer than this many minutes between
  // two transcript entries is idle and not counted in active_s. machineSampleMin (S9, lib/machineSample.js) = while the
  // board runs, a load row with free memory and CPU every this many minutes; 0 = off (the default: the fill/start load
  // rows and the gate rows' memory readings answer how many tracks fit, and a sample only while the board runs has gaps).
  metrics: { idleGapMin: 5, machineSampleMin: 0 },
  // The "Turns and tools" block in `ravenseat cost` (lib/turnTools.js): contextThresholdK = the context (thousands of
  // tokens) a turn's cost is counted above or below. A measurement only.
  cost: { contextThresholdK: 200 },
  // Helper agents: optional reviewers on top of the fixed ones (lib/queueHelpers.js). One runs for a task when it is
  // enabled AND at least one condition hits: classes, labels, paths (a changed file matches), mostlyPaths (more than
  // half of the changed files match), plan (the task has a plan entry), minMissionItems (numbered points in the
  // mission). `ravenseat helpers on|off <agent>` (and the board's "Helper agents" tab) switch them in queue.json, which wins.
  // Path patterns: "dir/" = the folder from the root, "*.md" = that file name anywhere, "**" = any folders.
  helpers: {
    'reviewer-challenger': { enabled: true, classes: ['U'], labels: ['bug'] },
    'reviewer-design': { enabled: true, labels: ['visual'], paths: [] },
    'reviewer-tests': { enabled: false, classes: ['D', 'D+'], labels: ['bug'] },
    // acceptance (DR-3): a task with acceptance criteria gets the gap reviewer even while it is off (one reason line).
    'reviewer-gap': { enabled: false, plan: true, minMissionItems: 8, acceptance: true },
    'reviewer-docs': { enabled: false, mostlyPaths: ['docs/', '*.md'] },
    // The short review for a project with no gates or no CI (lib/controls.js). Off: `ravenseat helpers off reviewer-light`.
    'reviewer-light': { enabled: true, whenControlsMissing: ['K'] },
    // The intake triage (lib/queueTriage.js): runs before the start, not after receive; its rule is `triage` below.
    triage: { enabled: true },
  },
  // Intake triage (lib/queueTriage.js, the `triage` helper): before `fill` starts a task that was added or last edited
  // minAgeDays ago or more (null = no age rule), or that an agent added (agentAdded, once), a short read-only agent
  // checks it against the current code: ready, done, stale or adjust. Never fix tasks or continuations. At most
  // maxPerFill triage steps per fill; a printed step is not printed again for askAgainMin minutes. Off: `ravenseat helpers
  // off triage` (or helpers.triage.enabled false). Lite mode: off unless switched on in the queue.
  triage: { minAgeDays: 3, agentAdded: true, maxPerFill: 3, askAgainMin: 60 },
  // The plan review before a risky task starts (DR-1, lib/planReview.js): a fixed five-point checklist on the triage's
  // step (one agent, one pass) for a task whose class is in `classes` or that meets an accepted sensitive zone (catalog
  // kind zone). mode: advisory (the default: the notes go into the mission, the task starts), block (an "ask" becomes an
  // owner question before the start; off by default since it stops work) or off.
  planReview: { mode: 'advisory', classes: ['D+'] },
  // The mission's optional blocks (DR-2): riskFirst = a task's `risk_first` (the riskiest assumption) is checked first,
  // and a zone task without one is told to prove the choice can be reversed. The block appears only when it applies.
  // toolCatalog (tc1): the "Tools here" block (missionText.js toolCatalog), on: about 150 tokens that spare denied npx tries.
  mission: { riskFirst: true, toolCatalog: true },
  // Door and blast radius (MS-1, lib/mergeDanger.js; the switch is lib/doorShow.js): show = the mission and reviewer
  // sentences, the DOOR line at receive and the values on cards, decide and the PR body. Display only, never a stop.
  mergeDanger: { show: true },
  // The checks before a task starts (PS-1..4, lib/startChecks.js), each a WARNING or NOTE only, never a stop (so all on):
  // missionPaths = paths the mission names outside owned_files / shared_patch / reads (add and start), emptyOwnership = a
  // K, D or D+ with no owned_files (add and start), sizeNotSet = a D or D+ without content_min is stored as null and
  // shown as "size not set" (the estimate still counts 30), ownerQuestionCount = at receive, ownerQuestions=<n> against
  // the items in the report's owner question section, maxTaskMin = a task whose content_min is over this many minutes
  // gets one line suggesting a split (PS-6, full mode, 0 = off), criteriaClasses = a task of these classes with no
  // acceptance, no done_when and no no_criteria_reason gets one line (PS-7, [] = off), ownershipProse = the mission's
  // "Owned files:" statement against owned_files (PS-5, OWN-1): warn (one line at add and start), refuse (add stops
  // with the same line; for a repo where every unowned file is a merge stop) or off. warn: the one PS check that can
  // stop is opt-in.
  planChecks: {
    missionPaths: true,
    emptyOwnership: true,
    sizeNotSet: true,
    ownerQuestionCount: true,
    maxTaskMin: 180,
    criteriaClasses: ['D', 'D+'],
    ownershipProse: 'warn',
  },
  // The checks at receive that hold the track's word against the record (lib/receiveClaims.js), each a WARN line in the
  // output and the review package, never a stop, 0 tokens (so on): claims = gates=OK, probe red then green and added
  // tests against the track's gate rows in the time log (RA-1); fixRoundLimits = a fix round's own diff against green
  // gates, the task's owned files, the protected paths and fixRoundMaxLines changed lines (LN-2; 200: a fix is a few
  // dozen lines, past 200 it is new work that wants its own review). unregisteredQuestions (audit gap 1, the one stop
  // here): ownerQuestions=<n> with fewer than n questions registered sends the delivery back as a fix round with the
  // exact `ravenseat question` command. On, although it can stop a merge: off, the owner gets a card with no advice.
  // wideProbe (RCV-1): a command receive asks before the quick gate; a FULL line, or a pick of at least wideShare of the test files, defers the gate to the batch gate. null = off.
  receiveChecks: { claims: true, fixRoundLimits: true, fixRoundMaxLines: 200, unregisteredQuestions: true, wideProbe: null, wideShare: 0.6, planBudgetSec: { U: 20, K: 45, D: 180, 'D+': 300 } },
  // When a focus has ended (every stage done, or its period `to` is over; lib/logic/ranking.js "When the focus has
  // ended"): continueWhenEmpty false (the default) pauses the queue (fill starts nothing) and asks the owner one
  // question in "Waiting on you": set a new focus or continue the regular queue. true = the queue continues by itself
  // (rest fill keeps filling, an expired focus is ranked as without focus), with one line saying so. A focus can
  // override it: ravenseat focus set ... --continue-when-empty on|off. A project that never set a focus is not affected.
  // restDefault (B22, owner decision 2026-11-19): what a NEW focus does with the tasks outside its steps when nothing
  // chooses (`focus set` without --rest, or a board save with no rest and no focus to keep one from). fill (the
  // default): they start when the focus leaves a slot free. wait: they do not start until the focus changes. fill is
  // the default because wait can stop work without anything saying so, and anything that can stop work is off by
  // default; someone who wants a strict focus picks wait once. An existing focus keeps its stored rest.
  focus: { continueWhenEmpty: false, restDefault: 'fill' },
  // The Plans room's Roadmap (plans/plans-tab-ux-review-2026-11-19.md P1 to P3, owner decision 2026-11-19: concept B
  // "as recommended"). None of these can stop work; they only choose what the board shows first. Read fresh by the
  // board (plansView below), so a change in the gear applies on the next poll.
  //   startView         where "Plans" opens: roadmap (default), overview or list (Plan entries).
  //   roadmapLayout     auto (default: columns from 1200 px, one list below), columns or list. A viewer's own choice
  //                     on the board wins (remembered per browser); below 700 px it is always one list.
  //   roadmapFoldAfter  rows a long section shows before "Show n more" (0 = never fold); Done is folded until opened.
  //   leadFromDocument  a plan without a summary shows the lead of its plan document (the server reads it, cached per
  //                     file). false reads no document for the roadmap; the reader still opens them.
  //   searchDocuments   P5: the Roadmap and Plan entries search also looks in the plan documents (the server reads them
  //                     through the /api/doc guard, cached per file) and shows the matching sentence under the row. On
  //                     by default (owner answer 8, "as recommended"); false for a very large document folder, where
  //                     the first search after a change has to read every plan document.
  //   inboxTriage       P7: when Claude sorts the Inbox (writes proposals with `ravenseat plan propose`): on-request
  //                     (default: only when /plans runs or the owner asks; it costs tokens), idle (the INBOX line asks
  //                     the orchestrator to sort when a slot is free) or off (plan propose refuses).
  //   inboxAutoApply    P7: false (default): every proposal waits for the owner's Accept on the board. true: a
  //                     proposal for a captured plan that keeps the priority later and names no merge is applied at
  //                     once. Off by default because it changes plans without the owner.
  //   decisionNote      PG-1 (lib/planGate.js): a plan of size L or XL, or one in an accepted sensitive zone, expects a
  //                     one-page decision section (plugin docs/decision-note.md, a source with role decision); /plans
  //                     writes it and plan get shows its state. false: no section is expected and readyCheck is silent.
  //   readyCheck        PG-3: setting such a plan to ready without a complete section. advisory (default): one
  //                     WARNING naming what is missing. block: the edit is refused (off by default, it stops work).
  //                     off: nothing. A skip with a reason (plan edit --skip-decision) lets it through in every mode.
  //   checkpoint        PG-4 (lib/checkpoint.js): staged queueing. A gated plan (L, XL or a zone), or the "smallest
  //                     version first" answer, queues stage 1 and the rest waiting on one question CP-<plan> that
  //                     opens when stage 1 is done. offer (default): /add-to-queue offers it as the recommended answer
  //                     for a gated plan; always: stages a gated plan without asking; off: queues it all, as before.
  //                     The rest waits for one owner answer, which stops work, so it is never applied without a choice.
  //   postCheck         PG-6 (lib/planPostCheck.js): a plan whose queue tasks are all done gets a row in Statistics
  //                     (size estimate against the tasks and fix rounds, estimate against the measured time, the cost)
  //                     and, only when its decision section has a success measure, one owner question PC-<plan>
  //                     ("Met, partly, not met?") that holds no task. true (default); false: neither.
  //   tolerance         TOL-1 (lib/planTolerance.js): a plan in flight whose tasks plus fix rounds, or cost, pass this
  //                     factor x its size registers one owner question TOL-<plan>; its unstarted tasks wait on it.
  //                     1.5 (default); 0: off.
  //   devilsAdvocate    PG-7 (lib/devilsAdvocate.js): /plans offers a challenger run on the decision section of an XL or
  //                     zone plan (three objections and the cheapest test, appended under the section). false
  //                     (default): no offer; it costs one agent run per use, and the premortem lines come first.
  plans: {
    startView: 'roadmap',
    roadmapLayout: 'auto',
    roadmapFoldAfter: 8,
    leadFromDocument: true,
    searchDocuments: true,
    inboxTriage: 'on-request',
    inboxAutoApply: false,
    decisionNote: true,
    readyCheck: 'advisory',
    checkpoint: 'offer',
    postCheck: true,
    tolerance: 1.5,
    devilsAdvocate: false,
  },
  // The large batch line at add (PG-8, lib/planGate.js largeBatchLine): `ravenseat add` with at least largeBatchWarn
  // tasks that have no plan entry (or fewer, whose estimate is over a week at the measured pace) prints one WARNING to
  // consider /plans first. It never stops the add; 0 turns it off.
  add: { largeBatchWarn: 5 },
  // The shape-first question (PG-2, lib/planGate.js): when a request with no plan entry splits into more than
  // `threshold` tasks, or meets an accepted sensitive zone, /add-to-queue asks once: shape it first (recommended), the
  // smallest version first, or all now. nudge: offer (default: the question, never a stop), always-shape (shape
  // without asking first; the user can still decline) or off (as before). `ravenseat plan shape --tasks <n>` prints it.
  shape: { nudge: 'offer', threshold: 5 },
  // Sensitive zones (PG-5, lib/catalogZones.js): detect (on) matches tasks against the zones the owner accepted in the
  // catalog (kind zone) for the plan gate, the plan review, the riskiest assumption, a NOTE line at add and a card
  // badge. It only raises attention and does nothing while no zone is accepted (Ravenseat ships none; `catalog zones`
  // proposes some). Off: no task is ever in a zone.
  zones: { detect: true },
  // Read guard (hook-read-guard.mjs): in addition to the built-in lists.
  readGuard: {
    // false = no read denials at all (auto-loaded files, large and long files) and no read hint; privatePaths read:false
    // is separate and stays on. On by default: today's behavior.
    enabled: true,
    agentTypes: [], // more agent types the guard applies to (track, track-d and the reviewers are already included)
    autoLoaded: [], // files Claude Code loads itself and that must never be read with Read
    largeFiles: [], // glob patterns for files that must always be read in excerpts
    maxLines: 300,
    blockLines: 2000,
    // A denial of a large or long file carries the file's outline (headings, top-level declarations, line numbers;
    // lib/readOutline.js). It only adds text and fails open; false gives the denial text without it.
    outline: true,
  },
  // Merge guard (lib/mergeGuard.js): paths a track may only change when its task owns them (owned_files or
  // shared_patch). Otherwise merge-track.mjs stops before the merge (exit 4; --allow-guard overrides). These paths can
  // run code or give instructions with the owner's rights in the orchestrator session: hooks, settings, agents, skills,
  // the orchestrator scripts and the queue config. "folder/" = the folder from the root, "dir/file" = that exact path,
  // a bare name (no slash) = that file name in any folder, an entry with * or ? = a glob (without a slash on the file
  // name in any folder, with a slash on the path from the root, "**/" = any folders). An empty list leaves only the floor (CORE_PROTECTED in lib/mergeGuard.js), which holds whatever this says.
  // A list in queue.config.json REPLACES this one (lists are not merged): copy the entries you want to keep.
  // The match ignores case (lib/mergeGuard.js): .CLAUDE/ and .claude/ are the same folder on Windows and macOS.
  protectedPaths: [
    '.claude/', // project settings, hooks, agents, skills, rules
    '**/.claude/', // the same in a subfolder (Claude Code reads nested settings, skills and rules there too)
    '.claude-plugin/',
    '.githooks/',
    '.husky/', // git hooks through core.hooksPath: they run on every commit in the main checkout
    'lefthook.yml', // lefthook git hooks (any folder)
    '.lefthook.yml',
    'lefthook-local.yml',
    '.github/',
    '.vscode/', // tasks.json with runOn folderOpen runs when the folder is opened
    '.mcp.json',
    'CLAUDE.md', // instructions to the orchestrator session (any folder: Claude Code loads nested ones too)
    'CLAUDE.local.md',
    // Other tools' instruction files (TTM-3): they steer Codex, Cursor, Copilot and other agents the way CLAUDE.md and
    // .claude/ steer Claude. AGENTS.md in any folder (nested ones are read too); copilot-instructions.md by its exact
    // path, so it stays protected when a project removes .github/.
    'AGENTS.md',
    '.agents/', // agent skills and settings shared across tools
    '**/.agents/',
    '.cursor/', // Cursor rules and settings (nested .cursor/rules are read too)
    '**/.cursor/',
    '.codex/', // Codex project config
    '.github/copilot-instructions.md',
    '.npmrc', // npm config (any folder): script-shell, registries and tokens
    '.yarnrc', // yarn 1 config (yarn-path runs a file)
    '.yarnrc.yml', // yarn 2+ config: yarnPath runs arbitrary JavaScript
    '.pnpmfile.cjs', // pnpm hooks: code run on every install
    '.gitattributes', // filter and diff drivers, merge strategies
    'eslint-rules/', // local lint rules (GATE-LINT-1): code the lint gate loads and runs on every gate
    'scripts/orchestrator/', // the installed queue scripts and hooks
    'plugin/scripts/orchestrator/', // the same, in the plugin's own repo
    'plugin/hooks/',
    'plugin/agents/',
    'plugin/skills/',
    'plugin/.claude-plugin/',
    'queue.config.json',
    'CLAUDE.queue.md',
    'settings.queue.json',
    // The project catalog (lib/catalog.js): the design choices a track works under; a track that could edit one could
    // loosen the rule it breaks (owner decision 16.11, the scope drift plan question 7).
    'docs/queue/catalog/',
    // The same catalog in the opt-in one-folder layout (IN-5, lib/projectRoot.js configHome). The config and the rules
    // there are covered by the bare names above and on the floor (lib/mergeGuard.js CORE_PROTECTED).
    '.ravenseat/queue/catalog/',
    'package.json',
    'package-lock.json',
    // Every common lockfile: a changed lockfile changes what the main tree installs.
    'npm-shrinkwrap.json',
    'yarn.lock',
    'pnpm-lock.yaml',
    'bun.lock',
    'bun.lockb',
    'poetry.lock',
    'uv.lock',
    'Pipfile.lock',
    'Cargo.lock',
    'go.sum',
    'Gemfile.lock',
    'composer.lock',
    // The same for other languages: a new library is the owner's call (dependencyFiles above softens these in lite).
    'requirements*.txt',
    'go.mod',
    'Gemfile',
    'pom.xml',
    'build.gradle',
    'build.gradle.kts',
    'composer.json',
    // The test, lint and type configs (any folder): a track must not get green by switching a check off, narrowing
    // what a runner collects or loosening a threshold. Formatter configs are left out (formatting cannot hide a bug).
    // Some of these files hold more than check config (pyproject.toml, Cargo.toml, setup.cfg, Makefile): a task that
    // has to change them owns them in owned_files.
    'vitest.config.*',
    'vitest.workspace.*',
    'jest.config.*',
    'playwright.config.*',
    'cypress.config.*',
    'karma.conf.*',
    '.mocharc*',
    'tsconfig*.json',
    '.eslintrc*',
    'eslint.config.*',
    'biome.json*',
    'pytest.ini',
    'tox.ini',
    'setup.cfg',
    'conftest.py',
    'pyproject.toml',
    'mypy.ini',
    '.coveragerc',
    '.flake8',
    '.golangci.*',
    'Cargo.toml',
    'Makefile',
    'Justfile',
    'justfile',
    '.pre-commit-config.yaml',
    'phpunit.xml*',
    '.rspec',
  ],
  // Test-weakening warning (lib/testWeakening.js): `receive` reads the task branch's diff against the merge base and
  // reports deleted test files, test files moved out of the test paths and skip or focus markers on ADDED lines in
  // test files (.skip(, .only(, xit(, @pytest.mark.skip, #[ignore], t.Skip(, @Disabled …). A warning in the receive
  // output and a "Test weakening" section in 00-package.md, never a stop. testPaths: more test file globs (same rules
  // as protectedPaths). markers: more regular expressions (JavaScript syntax) for an added line in a test file.
  // focusStop: a focus marker (.only, fit, fdescribe) on an added line stops `merge` (--allow-focus overrides, logged);
  // false = only the warning. findingLog: what the check finds also becomes a row in the finding log (source
  // test-weakening, class test-weakening), so a weakened test counts when the same failure comes back. On by default: it
  // prints nothing and stops nothing; false = no row. silentSkip (GF-4): an added JS/TS test whose body returns before its
  // first assertion or only logs is one more part of the same warning. On: text only, 0 tokens, never a stop; false = off.
  testWeakening: { enabled: true, focusStop: true, findingLog: true, silentSkip: true, testPaths: [], markers: [] },
  // Decision signals at receive (lib/decisionSignals.js, phase 1 of the question level study): a new package, a migration
  // or schema file, at least deleteMin deleted non-test files, and unstated choices (a change of at least bigDiffLines
  // lines without Assumptions, or owner question text with ownerQuestions=0). One SIGNALS line, a record on the task,
  // one time log row per delivery and rows in "Decided for you". On by default: read from the diff receive already has,
  // no tokens, never a stop. false = none of it.
  decisionSignals: { enabled: true, deleteMin: 3, bigDiffLines: 300 },
  // The loop line in a track (A1, lib/loopHint.js, hook-tool-trouble.mjs): the same normalized failure `repeats` times
  // with file edits between gives the track one neutral additionalContext line, once per failure signature. On by
  // default: about one line of tokens, only on a loop that costs far more, and it never stops or denies. false = no
  // line and no edit count.
  loopHint: { enabled: true, repeats: 3 },
  // The local test run log (scripts/test-runs.mjs, TC-1): one row per `npm run test:changed` and plain `npm test` run in
  // <dataFolder>/test-runs.jsonl (time, mode, picked and total files, run time, exit, test and failed counts), read with
  // `node scripts/test-changed.mjs --stats`. It never leaves the machine and is capped in size; a failure to log never
  // fails a run. false = no rows.
  testRuns: { log: true },
  // Load-adaptive test:changed (scripts/test-load.mjs, roadmap 0s V9): with CPU at least 70 % or free memory under 20 %
  // vitest gets a quarter of the cores and 120 s timeouts. Off by default (TSP-4: no throttling the owner did not turn
  // on). workers and testTimeoutSec: fixed vitest --maxWorkers and test/hook timeouts for every test:changed run
  // (null = the vitest config's values).
  testChanged: { adaptLoad: false, workers: null, testTimeoutSec: null },
  // The reuse and scope facts at receive (lib/scopeNotes.js, bolk B1 of the scope drift plan): one NOTE line each and a
  // "Reuse and scope" section in 00-package.md, never a stop, no tokens. reuse: a name the diff defines (JS/TS) that the
  // base already defines in another file (git grep -w on the merge base). newFolders: an added file in a folder at depth
  // 1..folderDepth the base does not have. dependencies: a new package whose purpose (dependency-purposes.json) the
  // manifest already covers. drift: how many changed files lie outside owned_files, shared_patch and reads, and where.
  // ignoreNames: more names reuse skips (on top of main, run, setup ...). On by default, also in lite (owner decision
  // 16.11): they are facts, like the ownership notes. The two opt-in guards on top of drift (bolk B7) are OFF: driftGap
  // (V6) lifts reviewer-gap in when at least driftGapFiles files and over driftGapShare % of the change lie outside the
  // task's files and reads, which costs a reviewer run; driftWarn (V7) warns while a track writes such a file, which can
  // make a track stop and ask when owned_files was a rough guess.
  scopeNotes: {
    reuse: true,
    newFolders: true,
    dependencies: true,
    drift: true,
    ignoreNames: [],
    folderDepth: 2,
    driftGap: false,
    driftGapFiles: 4,
    driftGapShare: 40,
    driftWarn: false,
  },
  // The project catalog in docs/queue/catalog/ (lib/catalog.js, bolk B3 of the scope drift plan). doctor: a WARN row
  // when `ravenseat catalog check` finds an error (a design choice set to accepted without the owner, a broken file).
  // planLinks: a plan entry's `decisions` link to an id the catalog does not have is a warning on plan new and edit.
  // Both only state facts and stop nothing, so they are on; neither does anything without the folder.
  // missionExcerpt and reviewExcerpt (lib/catalogExcerpt.js, bolk B4): the part of the catalog that meets the task's
  // files goes into its mission and its review package, capped at excerptTokens (200 to 6000). On by owner decision
  // 16.11: it is only text, costs nothing without a catalog, and its heading says how many tokens it used.
  // index (lib/catalogIndex.js, bolk B5): the generated index of the code's exports and @shared blocks, built at receive
  // and for the missions, feeds the excerpt and the near names (V1b). Off: the plan puts it on the opt-in list.
  // checks, checkStop, gateAfter (lib/catalogChecks.js, bolk B6): a design choice's `check:` rule is tried on the added
  // lines at receive (on: a line, never a stop, and a rule exists only when the owner writes one); mode stop stops the
  // merge only with checkStop on (off: what can stop work is opt-in); a rule broken in gateAfter (2 to 20) separate tasks
  // becomes a gate proposal for the project's own lint, only with learning.proposals on.
  // captureAnswers (roadmap 0z Z-A): off | explicit | suggest. explicit: an owner's answer becomes a proposed design
  // choice only when the owner asks (resolve --keep, the board's button); suggest also marks the questions that read like
  // a lasting rule (noise, so not the default); off: never, and catalog propose refuses. Only the owner accepts.
  // stackFacts (roadmap 0å KD-2): the stack words of the owner's accepted stack entries join facts.stacks on the Checks
  // tab, so `stack:<word>` recipes hold and the dep-audit card names the audit command. On: it can change which cards
  // show and stops nothing, and only accepted entries count; off gives the cards from the manifests alone.
  // depsExcerpt (roadmap 0å KD-3): the excerpt gets a row per dependency the task's files import, with the locked
  // version, the local types or README and the docs link. On: only text inside the same cap, cut before the reuse rows,
  // no network; it fixes code written for another major version than the one installed. Off: the excerpt as before.
  catalog: {
    doctor: true,
    planLinks: true,
    missionExcerpt: true,
    reviewExcerpt: true,
    excerptTokens: 1500,
    index: false,
    checks: true,
    checkStop: false,
    gateAfter: 3,
    captureAnswers: 'explicit',
    stackFacts: true,
    depsExcerpt: true,
  },
  // "Not building" (lib/notBuilding.js, roadmap 0f): the catalog's entries for what the owner chose not to build.
  // match: a new task at add, a track's proposals at receive and a captured plan that read like such an entry (its
  // keywords) get one INFO line with the date and the reason. Advice only, it stops nothing and costs nothing without a
  // catalog, so it is on in lite and full. Doctor's revisit row follows it too. The drafts follow catalog.captureAnswers.
  notBuilding: {
    match: true,
  },
  // The dependency audit against OSV.dev (lib/osv.js, roadmap 0å KD-4). audit: manual, so the network is used only when
  // the owner runs `ravenseat catalog deps --audit` (the first real run also needs --yes); off refuses the command and
  // hides the card and the doctor line. privateScopes: names or prefixes that are never sent, besides what the lockfile
  // shows is private (workspace, file:, link:, git, a path, another registry); empty, since nothing else can be known.
  // auditStop: a vulnerable package stopping a merge is KD-5; registered here, wired to nothing, and off, since it can
  // stop work.
  deps: {
    audit: 'manual',
    privateScopes: [],
    auditStop: false,
  },
  // Task links (lib/taskLinks.js, cli/taskLinksCheck.mjs, roadmap 0p2 step B2). addWarn: add and edit print one WARNING
  // line when a task link (a plan source, a `sources` entry, a path in `source`) is dead, its anchor finds no heading,
  // or the file is gitignored; the task is saved anyway. doctor: one INFO row with counts over the open tasks' links,
  // only when there is a finding. Both only state facts and stop nothing, so they are on.
  links: {
    addWarn: true,
    doctor: true,
  },
  // Tidy (lib/tidy.js, cli/tidy.mjs, roadmap 1b): merged worktrees and branches left behind, anywhere on disk.
  // doctor: one INFO row with the count and size of what `ravenseat tidy --execute` would remove (only when there is
  // something); display only, so on. afterMerge: after a merge, the task's worktrees outside .claude/worktrees go too,
  // by the same rules; off, because deleting cannot be undone, even when the branch is merged. minAgeHours: a worktree
  // changed more recently stays (a fresh worktree with no commits looks merged); 3, as cleanup-worktree --all.
  tidy: {
    doctor: true,
    afterMerge: false,
    minAgeHours: 3,
  },
  // Doctor's own sections (cli/doctor.mjs). installCheck (IN-2, lib/pluginInstall.js): the "plugin" section, which
  // Ravenseat installs Claude Code lists, which one runs here, two on at once, a running copy older than its marketplace
  // clone. Reads local files only, warns, costs 0 tokens and stops nothing, so on; off exists because it reads files
  // outside the project (the Claude folder's plugin lists and user settings).
  doctor: {
    installCheck: true,
  },
  // GitHub issues (GH-1 and GH-2: cli/issues.mjs, lib/githubIssues.js, lib/issueLink.js). refsTrailer: a task linked to
  // an issue gets "Refs: #12" in its merge commit; local, no network, and it never closes the issue, so on. labelMap:
  // `ravenseat issues import` routes an issue by its labels ({ "ready-for-agent": "task", "needs-info": "plan",
  // "bug": "K" }); empty = off, so every import is a plan in the Inbox unless --as task says otherwise.
  // onPush (GH-3, cli/ghWrite.mjs): what `ravenseat issues report --post` does to a linked issue after a push: "off"
  // (nothing; the command refuses), "comment" or "close", with a fixed template, after a preview and the owner's y/N.
  // Off by default: it sends data out, often to a public repo.
  issues: {
    refsTrailer: true,
    labelMap: {},
    onPush: 'off',
  },
  repos: {}, // XREPO-DEP-1 (lib/crossRepo.js): short name -> other repo folder, relative to the main tree; depends_on "<repo>:<id>" waits until that task is done there (read-only)
  // Load guard (queueLogic.loadGuard): `next`, `start` and `fill` refuse new starts (exit 7) while free memory
  // (os.freemem / os.totalmem, percent) is below minFreeMemoryPct. null = off. `queue.mjs limit minFreeMemoryPct`
  // sets the value for the queue and wins over this one.
  // Default 10: a full machine makes gates red from timeouts and memory, not from code. macOS reports little free
  // memory (the page cache counts as used), so there the default is off; set a number to turn it on.
  //
  // Adaptive slots (lib/loadSlots.js): above the hard limit, the number of parallel slots follows the load instead of
  // always being maxConcurrent. All slots at or above allSlotsFreeMemoryPct free memory, minSlots at the hard limit,
  // linear in between. CPU is optional: both allSlotsCpuPct and minSlotsCpuPct set (e.g. 60 and 95) turns it on; it
  // costs a ~200 ms sample per call. adaptive false (or QUEUE_LOAD_ADAPTIVE=off) = the fixed maxConcurrent as before.
  // On macOS the memory part is off by default for the same reason as the hard limit.
  // idleFloorFreeMemoryPct (IN-14, finding #51): with no track running, the hard limit still lets one track start
  // unless free memory is below this floor. Default 5 (why: logic/guards.js idleFloorFor); null = no exception.
  loadGuard: {
    minFreeMemoryPct: process.platform === 'darwin' ? null : 10,
    minFreeDiskGb: 5, // FR-22: no new starts and no full gate under 5 GB free on the worktree drive (lib/loadSlots.js diskHold); 0 = off
    idleFloorFreeMemoryPct: 5,
    adaptive: true,
    minSlots: 1,
    allSlotsFreeMemoryPct: process.platform === 'darwin' ? null : 15, // LG-1 (07.12): 40 was too strict on a normal dev machine; keep above minFreeMemoryPct
    allSlotsCpuPct: null,
    minSlotsCpuPct: null,
    // labelOutside (FL-10): the LOAD line and the load guard say whose load it is, the queue's tracks or other
    // programs (lib/loadSlots.js loadAttribution, an estimate), with a hint that fits. Default on: it only reads, stops
    // nothing and costs no tokens beyond one clause. Friction: two short lines more under a LOAD line; false = the
    // line of before exactly.
    labelOutside: true,
    // topProcesses (FEEDBACK #67, lib/loadSlots.js topProcesses): under a LOAD line, the top 5 processes by memory now
    // (name, MB, pid). Default on: one process listing only when a LOAD line is printed, it stops nothing and costs no
    // tokens beyond a line; a failed listing gives no list. false = no listing.
    topProcesses: true,
  },
  // The queue for heavy gate runs (lib/gateQueue.js): a gates.mjs --quick/--full whose last run of the same kind took at
  // least heavyAfterSec waits for one of `slots` slots shared by the whole machine (a folder under the temp folder), across
  // worktrees and projects. No history counts as light, so a small project never notices it. QUEUE_GATE_QUEUE=off|on
  // overrides `enabled`. The time budget starts after the wait. Waiters are served by class (base runs in the main
  // checkout, then receive, then a track's own runs), then first come, first served; one that has waited agingMin
  // minutes counts as base, so no run is starved.
  // staleMin: a holder touches its slot every 30 s; a slot whose heartbeat stopped this many minutes ago is taken over
  // (0 = no heartbeat, the old 3 h rule). A 6 h ceiling always holds (roadmap 0s V11).
  gateQueue: { enabled: true, slots: 1, heavyAfterSec: 120, agingMin: 10, staleMin: 5, maxWaitMin: 30, stuckMin: 20, priority: 'classes', fastSlots: 1, fastMaxFiles: 5, fastMaxMin: 5 },
  // A temp folder of its own for each gate run, removed afterwards (lib/gateTemp.js): what a project's tests leave goes with
  // it. enabled false gives the gate commands the normal temp folder.
  gateTemp: { enabled: true },
  // The process guard (lib/processGuard.js, roadmap 0s, owner 16.11). register: every guarded run (gate commands, done
  // commands, the base gate, wait runs) writes <dataFolder>/processes/<pid>.json while it runs. sweep: doctor, the pulse
  // check and the Checks tab name the ones that outlived their starter or their time budget, with the stop command.
  // autoKill: doctor and the pulse check also end those (only after confirming each is a Ravenseat guard); off, since it
  // can stop work. lowerPriority: the guard of a gate, done or base run lowers it to BELOW_NORMAL (never IDLE); off,
  // since a lowered run starves when other work fills every core and then runs out of its time budget.
  // heavyQueue: a track agent's heavy command (npm test, vitest, playwright, redteam) outside `ravenseat heavy --`
  // (lib/heavyCommand.js, V10): warn adds a note, deny stops it with the wrapped command, off says nothing. Tracks only.
  processGuard: { register: true, sweep: true, autoKill: false, lowerPriority: false, heavyQueue: 'warn' },
  // overtimeFactor: a running track over this many times its estimate gets a doctor WARN and a Checks card, never a
  // stop (roadmap 0s V4, 2 by owner decision 16.11). 0 = off.
  // tracks.launch* (SEAM-5, lib/trackLauncher.js): optional argv-only external launcher (local or cloud mode),
  // timeoutSec (1..300), opt-in launchEnvPass, allowed launchRoles (['track'] default) and launchPrepareWorktree.
  // autoMerge (AM-1): the user's on/off for run --once --auto-merge while tracks.launch is on; false refuses (default).
  tracks: {
    overtimeFactor: 2,
    launch: null,
    launchTimeoutSec: 60,
    launchEnvPass: [],
    launchRoles: ['track'],
    launchPrepareWorktree: true,
    autoMerge: false,
  },
  // The pause at the subscription's usage limit (lib/usageLimit.js): the StopFailure hook saves the reset time, and no new
  // tracks or fix rounds start until then (exit 12). pause false turns it off. scope "account" (UL-2): a limit of a
  // launched track's named account pauses only that account (the launcher gets paused_accounts), not the queue.
  usageLimit: { pause: true, scope: 'queue' },
  // The client format canary (lib/clientCanary.js, roadmap 0w W4). canary: doctor reads the tail of the project's newest
  // transcript and names a Claude Code version newer than the fixtures and rows read differently (one row, never FAIL),
  // and the Checks tab gets one medium card while such rows are seen. It shows, it never stops. Off hides both.
  // shapeLog: `ravenseat checks` writes the shape (keys, types, short codes, no values) of each new API error form in
  // the newer system form to <dataFolder>/client-shapes.jsonl, so the form can be confirmed for the fixtures. Off by
  // default: it writes a file nobody reads unless they report a form.
  // waitingLine (CX-0a): next and fill print one WAITING FOR CLIENT line per waiting task for another client, with the
  // pick command. A line that stops nothing, so on; off hides it (the task still never starts as an agent here).
  client: { canary: true, shapeLog: false, waitingLine: true },
  // Code Mode (lib/codeMode.js, C3): "warn" = one doctor INFO row while CLAUDE_CODE_EXPERIMENTAL_CODE_MODE is on (read
  // from the environment and ~/.claude/settings.json, never set), "off" = no row. No deny: Ravenseat supports the
  // official feature. The REPL counts in `ravenseat cost` are measurement and have no setting.
  codeMode: { policy: 'warn' },
  // Rolling copies of queue.json at a few ages (lib/stateSnapshots.js), in <dataFolder>/snapshots: on each write a tier
  // whose copy is at least as old as the tier takes the next younger copy, and the youngest takes the current state.
  // tiers: 2 to 8 ages such as "30m", "5h", "7d". enabled false turns it off.
  stateSnapshots: { enabled: true, tiers: ['1h', '5h', '1d', '2d', '7d'] },
  // A store commit that stopped part way (lib/store/index.js transaction, <dataFolder>/.journal): auto finishes it (or puts
  // the state before it back) when a command next takes the same lock; report leaves it for doctor --fix.
  store: { journalRecover: 'auto' },
  // Where the history lives (owner decision B5). rotateTimeLog: 'monthly' moves the time log to one archive per UTC month
  // next to it on the first write of a new month (times.jsonl -> times-2026-10.jsonl, lib/timeLogArchive.js); every reader
  // that needs older rows reads the archives too. 'off' keeps one file. archiveDoneAfterDays: done and cancelled tasks
  // untouched for that many days move from queue.json to <dataFolder>/queue-archive.json (lib/queueArchive.js), where
  // info, explain, undo, plans, statistics and the board still find them read-only. null = never.
  history: { rotateTimeLog: 'monthly', archiveDoneAfterDays: 30 },
  // The queue file itself (roadmap 2c3). missionInlineMax: add and edit move an inline mission longer than this many
  // characters to <dataFolder>/mission/<id>.md and store the path (lib/missionInline.js, cli/context.mjs
  // moveLongMission), so queue.json, which every command and board refresh reads and writes whole, stays small. The
  // agent reads the file as before. It stops nothing, so it is on; 0 turns it off.
  queue: { missionInlineMax: 16000 },
  // Auto-accept of agent proposals (lib/queueProposals.js): a proposal that fits the rules is approved by the queue
  // itself (in `queue.mjs add` and `orchestrator pulse`), logged and can be undone. Default off. `queue.mjs proposals
  // auto` and the board's gear write the queue's own rules (queue.json proposals.autoAccept), which win field by field.
  // Never D or D+, never with waiting_on, legal/owner labels, open legal points or protected paths, whatever is set here.
  proposals: {
    autoAccept: { enabled: false, classes: ['K'], maxEstimateMin: 60, maxValue: null },
  },
  // QA evidence: how the owner (or the queue itself) sees that a delivery works. A track writes one line
  // `EVIDENCE <type>[=<ref>[,<ref>...]]` in track-result.md, and `queue.mjs receive` stores it on the task (field `evidence`).
  qa: {
    // The evidence types a track may write. screenshot = the owner looks at a screen or route, test = a test file,
    // manual = something the owner checks by hand.
    evidenceTypes: ['screenshot', 'test', 'manual'],
    // Types closed automatically by `queue.mjs qa auto --run` when autoCommand is green (exit 0). They need a ref.
    autoTypes: ['test'],
    // Types whose ref is free text (what to check by hand); they are gathered in one manual round in `queue.mjs qa`.
    manualTypes: ['manual'],
    // The shell command `qa auto --run` runs from the project root, e.g. "npx vitest run {refs}". {refs} is replaced by the
    // refs separated by spaces (appended when the placeholder is missing), {id} by the task id. Either one command for every
    // auto type, or { "<type>": "<command>" }. null = qa auto only lists.
    autoCommand: null,
    // Labels that require evidence: receive warns when such a task delivers without an EVIDENCE line. [] = never warn.
    evidenceLabels: ['visual'],
  },
  // Branches never counted as queue branches (in addition to baseBranch).
  excludeBranches: ['main', 'master'],
  // Paths a cloud session cannot see (e.g. gitignored folders); a mission that points there is stopped.
  cloudHidden: [],
  // Cloud tracks (features.cloud turns them on, `ravenseat cloud setup` lists what they need). maxSessions: at most this many at once;
  // they share the plan's usage limits. start: "terminal" (the owner runs `ravenseat cloud-start`) or "routine" (`ravenseat cloud send`
  // fires the scheduled task at fireUrl, lib/cloudFire.js; the token is only ever in the environment, RAVENSEAT_CLOUD_TOKEN).
  // offerOnLeave: the orchestrator offers cloud-go once when the owner says they are leaving; false keeps it silent.
  // collect: what happens when a session has finished: off (you run the steps), ask (the orchestrator asks, then runs cloud collect),
  // auto (it runs cloud collect without asking; the local gates are heavy, so that is your choice). Merge follows the usual rules either way.
  // send: "off" (default; every cloud send is explicit) or "auto" (`ravenseat fill` dispatches suitable tasks matching
  // sendClasses to the cloud routine automatically when start is "routine", fireUrl + token are set and base is pushed;
  // weakened guard, requires --i-understand --by owner). sendClasses: subset of K and U eligible for auto-send.
  // deleteBranch: remove the session's branch from the remote after the merge. bundleMax: tasks in one session.
  cloud: { maxSessions: 3, start: 'terminal', fireUrl: null, offerOnLeave: true, collect: 'ask', send: 'off', sendClasses: ['K', 'U'], deleteBranch: true, bundleMax: 4 },
  // Weekly quota (queue.mjs capacity): when it resets, and the subscription name in the text (null = "weeklyQuota").
  capacity: {
    resetDay: null, // 0-6 (0 = Sunday)
    resetClock: null, // "HH:MM"
    timeZone: null, // IANA, e.g. "Europe/Berlin"
    planName: null,
    providerCommand: null,
    providerTimeoutSec: 10,
    acknowledgeMultiAccountTerms: false,
  },
  // Non-blocking external event stream sink (SEAM-5, lib/eventStream.js, plugin/docs/events.md): argv-only, off by default.
  events: { onEventCommand: null, filter: [], timeoutSec: 5 },
  // Queue board (queue-board.mjs).
  // Context guard (hook-context.mjs, lib/contextGuard.js). blockOtherChats: stop the message at 400k (CONTEXT_STOP) in
  // chats that are NOT the orchestrator. Default false: those chats only get the notice from 250k. The orchestrator's
  // own limits (compact, wind-down, hard stop) are not affected.
  // stopOrchestratorK: the orchestrator's message is blocked at this many thousand tokens ("continue:" sends it anyway);
  // 0 = off. CONTEXT_STOP_ORCHESTRATOR (tokens) wins. windDownK: from this many thousand tokens the orchestrator is in
  // wind-down and start, fill and next refuse (exit 6) until it compacts; 0 = off. CONTEXT_WIND_DOWN (tokens) wins.
  contextGuard: { blockOtherChats: false, stopOrchestratorK: 550, windDownK: 350 },
  // The track end gate (hook-track-end.mjs, SubagentStop): a track with no own commit and no end line is sent back once
  // (one extra turn). false = off.
  trackEnd: { gate: true },
  // Track PARTIAL (hook-track-context.mjs, contextGuard.trackPartial): at the 2nd compaction or this many thousand
  // tokens a track is told to deliver PARTIAL. 0 = off. TRACK_CONTEXT_WARNING (tokens) wins.
  // softK / softTurns: the soft checkpoint (CTX-SOFT-1), 0 = off by default; suggested on 150 and 80.
  trackContext: { partialK: 280, softK: 0, softTurns: 0 },
  // The cost guard (hook-context.mjs, lib/costGuard.js settings; COST-OPT, owner 10.12): mode 'notify' = the orchestrator
  // gets a notice when a running track passes factor x its baseline (the class average or its own estimate); 'off' = no
  // measurement, no notice, no log row. factor: the multiple (3). A track that has delivered never gets a notice.
  costGuard: { mode: 'notify', factor: 3 },
  // The compaction focus (hook-after-compact.mjs as PreCompact, contextGuard.COMPACT_FOCUS): one fixed short text added
  // to every compaction in every session, unless the user typed /compact <focus>. About 175 tokens once per
  // compaction, never a block. false = Claude Code's own summary instruction alone.
  compact: { focus: true },
  // Owner questions (IN-17, CLAUDE.queue.md "Orchestrator rules", contextGuard.afterCompactText). mode: remind = one
  // chat line each and the "N waiting on you" line, never a blocking dialog while anything can run; dialog = ask with
  // the dialog as soon as a question appears. remind stops nothing, so it is the default. format: brief = `ravenseat
  // decide` prints "<n>. [<id>] <context>", Question:, Recommendation: and one bulk-answer line (cli/decide.mjs);
  // plain = the output from before. brief stops nothing and adds a few lines per question, so it is on.
  // reminder (IN-20 FL-1): ladder = a question in full once, then the one line "N waiting on you: <ids>, I recommend
  // ..."; full = in full every round; off = no reminder line. ladder stops nothing and saves tokens, so it is on.
  // ack (OWNER-ACK, hook-owner-first.mjs; Q-U1 owner 12.12): true = the first tool call after an owner message is denied
  // once until a receipt line is written. Off by default: it costs one model round per owner message.
  ownerQuestions: { mode: 'remind', format: 'brief', reminder: 'ladder', ack: false },
  // How the orchestrator writes to the owner (EM-2, lib/projectFiles.js forMode): which style lines the project's
  // CLAUDE.queue.md carries in "Orchestrator rules". default = none (Claude's own writing, 0 tokens); engineer = the
  // engineer rules (answer first, length by kind, measured vs assumed); coworker = those plus one voice line. coworker
  // is the default as an owner-approved exception (2026-12-04) to "costs tokens means off": about 150 tokens of
  // always-loaded text (as cache reads) that should shorten the closings. It stops nothing.
  communication: { mode: 'coworker' },
  // The away loop offer (FL-5, hook-context.mjs, lib/ownerWait.js awayOfferLine): offer = when the owner says they are
  // leaving, the orchestrator gets one line to ask ONE question: a recurring check with `pulse-check --until <now +
  // maxHours>`. Off by default, since a loop costs tokens every tick. maxHours (10, one night) is where it ends itself.
  awayLoop: { offer: false, maxHours: 10 },
  rescue: { offer: true, everyMin: 5, maxHours: 10 }, // RESCUE-1, lib/rescuePulse.js: the stall offer (on: it costs nothing), the loop's minutes and hours
  // The grouped digest on return (FL-3, cli/since.mjs, lib/awaySummary.js digestGroups): groupQuestions = `ravenseat
  // since` groups what waits by what the owner does and numbers it once. On, since it replaces a longer catch-up and
  // stops nothing; false = the one "Waiting on you: N" line of before.
  report: { groupQuestions: true },
  // The update check (lib/queueUpdate.js): a plain GET of the published plugin.json at most once per 24 hours, sending
  // nothing about you. The board shows a banner; `ravenseat show` and `ravenseat doctor` one line (cli/update.mjs; show
  // only reads the cache and refreshes it in the background). false turns it off, and so does the old name
  // board.updateCheck false, DISABLE_UPDATES or CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC. It never stops any work; the
  // local "run ravenseat setup --settings" notice works either way.
  updates: { check: true },
  board: {
    port: 2000,
    title: 'Queue board',
    // The mascot's speech bubble: "chatty" (everything), "events" (only events and clicks) or "off" (no bubbles at
    // all, for every viewer; the choice in the gear is then locked). `queue-board.mjs --mascot <mode>` overrides it.
    mascot: 'chatty',
    // The old name of updates.check (below), still read: false here turns the check off too. Not a registry row of its
    // own (settingsRegistry.js INTERNAL); new configs use updates.check.
    updateCheck: true,
    // The Cloud tab: features.cloud is the switch for all of it, so the tab comes with it. false keeps the tab away with the module on.
    // queue.json board.showCloud wins (written by `ravenseat board-setting cloud on|off` and the gear). A saved Cloud view still opens.
    showCloud: true,
    // The Blocked column: tasks with an open blocker that needs action (queueLogic.STUCK_BLOCK_CODES) get a column of
    // their own right after In queue. Off by default. queue.json board.blockedColumn wins (written by
    // `ravenseat board-setting blocked on|off` and the gear).
    blockedColumn: false,
    // How the side panel (a task, Settings, the help) sits on a wide screen (QA-1c Q5). "float": over the board as an
    // overlay, so nothing in the work area reflows when it opens or closes, and a click outside closes it. "beside":
    // the board makes room for it (the docked panel from before), for those who prefer to read the board next to it.
    // Below 1200 px it is a modal sheet in both. Read fresh by the board, so a change in the gear applies at once.
    panelMode: 'float',
    // The key stays out of Claude's view (0l bolk 5): the board opens itself in the browser with the key and prints
    // the link without it; `ravenseat board open` opens it again. false prints the link with the key (weakened).
    hideKey: true,
    // The browser tab title starts with what waits on the owner, "(3) Queue board" (roadmap 0ø J1): the Decisions count
    // only, not running tracks, so the number means "you are needed". false keeps the plain title. Read fresh.
    titleCount: true,
    // Keyboard shortcuts on the whole board (J3): ? lists them, / search, g and a letter for a tab, j and k between
    // cards. Never in text fields or dialogs. false turns them all off (the Decisions keys and the card keys stay).
    shortcuts: true,
    // The command palette on Ctrl+K (J7): find a view, a card or a setting and go there, or copy its ravenseat command.
    // It never changes anything. Needs shortcuts on too. false leaves Ctrl+K to the browser.
    palette: true,
    // Structured search (J6): class:D status:blocked age>2d and the like in the search box, with suggestions. Plain
    // words search as before. false treats everything as plain words again.
    structuredSearch: true,
    // The quick filter buttons over the columns (J4): Changed 24 h, Older than usual, Red gate. Off in lite unless set
    // (resolveOwn below), so the lite board stays simple.
    quickFilters: true,
    // "Since you left" (roadmap 3e AW-2): a band at the top of Decisions with what happened in the window (merged,
    // recovered, blocked, waiting, spend, the latest events). Display only, on in lite and full. Read fresh by GET /api/since.
    sinceLast: true,
    // Its window: last-seen (the seen mark in <dataFolder>/seen.json, 24 h when there is none), 24h or 7d. A browser
    // may pick another choice for itself on the band; this is the default.
    sinceLastWindow: 'last-seen',
    // The "Next step" bar's tab hints (GitHub #3 step 3): on Plans the first "now" plan with a next step, on Checks the
    // most important open suggestion, when nothing waits on the owner and the queue has no next task. Display only.
    // Off by default (owner decision 05.12): the bar then shows only decisions and the queue's next task. Read fresh.
    nextStepHints: false,
    // The Timeline tab (roadmap TIDSLINJE T-A): the schedule (lib/queueSchedule.js) as a read-only chart and table.
    // Display only. Off in lite unless set (resolveOwn below), like the quick filters. Read fresh by the board server.
    timeline: true,
    // How many days ahead the Timeline shows (1 to 14; boardTimeline clamps). Beyond a few days the plan is mostly noise.
    timelineHorizonDays: 3,
    // The Timeline's rows: 'step' (one per focus step, what decides the order) or 'project'. A viewer can switch on the tab.
    timelineRows: 'step',
    // T-B: drag a task bar up or down in its focus step (ravenseat rank) or a step row (focus save) to change the order.
    // It writes only order, through the same server paths as the cards and the Focus tab, always with Undo.
    timelineDrag: true,
    // T-B: a drop first shows the dry run and what it does to the plan, then Save or Cancel. false saves at once, with
    // Undo in the toast.
    timelineDragPreview: true,
    // T-C: a band per focus step on the Timeline (P50 to P85 from a Monte Carlo over the measured ratios) and the
    // backtest's precision line. Read only; false shows the plan's bars and step ends without them.
    timelineUncertainty: true,
    // Demo mode (owner decision 22.11, lib/demoMode.js): an empty board that never had a task offers a made-up demo board
    // in its own folder, locked down on the server. On in lite and full; false hides the offer (Settings still opens it).
    demoOffer: true,
  },
  // AUTO-3 (owner 09.12.2026: one approval dialog froze the queue 4 h 20 min overnight): when a dialog in the main
  // session (a permission prompt, or Claude waiting for input) has waited afterMin minutes, hook-dialog-alert.mjs sends
  // ONE alert per dialog and writes one `dialog-wait` time log row (start, end, minutes) when it closes
  // (lib/dialogAlert.js). The alert goes to the desktop and, when command is set, to that command (exec form, no
  // shell, e.g. ["my-phone-push", "--title", "Ravenseat"]; the text, fixed words and minutes only, is the last argument).
  notify: {
    enabled: true,
    afterMin: 5,
    command: null,
  },
  // The modules that can be switched off (FEATURES above): { "cloud": true } turns one on. Unknown keys are ignored.
  features: FEATURES,
});

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Recursive merge: objects field by field, everything else (lists, numbers, text, null) is replaced. */
function merge(standard, own) {
  if (!isObject(own)) return own === undefined ? standard : own;
  const out = { ...standard };
  for (const [k, v] of Object.entries(own)) {
    if (k.startsWith('$') || k.startsWith('_')) continue; // $schema, _comment
    out[k] = isObject(standard?.[k]) && isObject(v) ? merge(standard[k], v) : v;
  }
  return out;
}

/** The project root (always the main tree, also from a worktree). How it is found: lib/projectRoot.js. */
function findRoot() {
  return roots().main;
}

let buffer = null;
let bufferKey = null;

/** The path to queue.config.json (QUEUE_CONFIG overrides, as in config()). */
function configFile(root = findRoot()) {
  // Where the file lies (the root, or the opt-in .ravenseat/ folder) is decided in one place: projectRoot.configHome.
  return process.env.QUEUE_CONFIG ?? require('./projectRoot.js').configHome(root).configFile;
}

/**
 * Parses the text of queue.config.json. A leading byte order mark is dropped (Windows editors and PowerShell 5.1
 * write one, and JSON.parse refuses it). Throws the JSON.parse error otherwise.
 * @param {string} text
 */
function parseConfigText(text) {
  return JSON.parse(String(text).replace(/^\uFEFF/, ''));
}

/**
 * The line and column (1-based) of a JSON.parse error: from the message when the runtime names them ("(line 3 column
 * 1)", newer V8), otherwise counted from "at position N" in the text. null when neither is there.
 * @param {string} message
 * @param {string} [text] the text that was parsed
 * @returns {{ line: number, column: number } | null}
 */
function parseErrorPosition(message, text) {
  const m = /line (\d+) column (\d+)/i.exec(String(message || ''));
  if (m) return { line: Number(m[1]), column: Number(m[2]) };
  const p = /at position (\d+)/i.exec(String(message || ''));
  if (!p || typeof text !== 'string') return null;
  const before = text.replace(/^\uFEFF/, '').slice(0, Number(p[1]));
  const lines = before.split('\n');
  return { line: lines.length, column: lines[lines.length - 1].length + 1 };
}

/**
 * The top-level keys written more than once in the text of queue.config.json, with the line of each (IN-12 #1).
 * JSON.parse keeps the last one in silence, so a block added at the top of a config copied from the example did
 * nothing. A small scanner: it walks the text once, skips strings, and records a string as a key only at depth 1
 * when a colon follows it. Text that is not JSON gives [] (readConfigFile reports the parse error instead).
 * Friction: a WARN in `ravenseat doctor` only, it stops nothing and costs no tokens, so no setting.
 * @param {string} text
 * @returns {{ key: string, lines: number[] }[]}
 */
function duplicateTopLevelKeys(text) {
  const src = String(text ?? '').replace(/^\uFEFF/, '');
  const seen = new Map();
  let depth = 0;
  let line = 1;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '\n') line++;
    else if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') depth--;
    else if (c === '"') {
      const start = i;
      i++;
      while (i < src.length && src[i] !== '"') {
        if (src[i] === '\\') i++;
        else if (src[i] === '\n') line++;
        i++;
      }
      if (depth !== 1) continue;
      let j = i + 1;
      while (j < src.length && /\s/.test(src[j])) j++;
      if (src[j] !== ':') continue;
      let key;
      try {
        key = JSON.parse(src.slice(start, i + 1));
      } catch {
        return [];
      }
      if (!seen.has(key)) seen.set(key, []);
      seen.get(key).push(line);
    }
  }
  return [...seen].filter(([, lines]) => lines.length > 1).map(([key, lines]) => ({ key, lines }));
}

/**
 * Reads and parses queue.config.json. A missing file is no error (the defaults apply, as before); a file that exists
 * but cannot be read or parsed IS one (H3 in plans/review-2026-11-02.md): running on the defaults would silently drop
 * the project's base branch, gates, migration guard and deploy commands.
 * @param {string} file
 * @returns {{ own: object, error: null | { file: string, message: string, line: number|null, column: number|null } }}
 */
function readConfigFile(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e?.code === 'ENOENT') return { own: {}, error: null };
    return { own: {}, error: { file, message: String(e?.message ?? e), line: null, column: null } };
  }
  try {
    const own = parseConfigText(text);
    if (!isObject(own)) return { own: {}, error: { file, message: 'the file must hold one JSON object ({ ... })', line: null, column: null } };
    // IN-12 #1: JSON.parse keeps the last of two equal keys in silence; `duplicates` names them (only when there are any).
    const duplicates = duplicateTopLevelKeys(text);
    return duplicates.length ? { own, error: null, duplicates } : { own, error: null };
  } catch (e) {
    const at = parseErrorPosition(e?.message, text);
    return { own: {}, error: { file, message: String(e?.message ?? e), line: at?.line ?? null, column: at?.column ?? null } };
  }
}

/**
 * What config() does after merge(), on its own so the tests and `ravenseat doctor` read a file the same way:
 *   - lite softens gitSurface and dependencyFiles to warn and turns reviewItems.stop, wiring.stop, scopeNotes.drift
 *     and features.focus off, unless the file sets them (the registry rows carry the same defaultByMode);
 *   - the old learning.idleGuardInfo false makes learning.idleGuardDays 0 (off), so the one row shows what is in force;
 *   - protectedPaths in the object form { add, remove } becomes one list (lib/mergeGuard.js resolveProtectedPaths): the
 *     defaults plus add minus remove, the floor kept. A list stays as it is; a malformed object gives the defaults.
 * @param {object} k merge(STANDARD, own)
 * @param {object} own the parsed queue.config.json
 */
function resolveOwn(k, own = {}) {
  // Lite is for a first try: what a surprised new user meets as a hard stop is a warning there, unless the file says otherwise.
  if (k.mode === 'lite') {
    if (own.gitSurface === undefined) k.gitSurface = 'warn';
    if (own.dependencyFiles === undefined) k.dependencyFiles = 'warn';
    if (own.reviewItems?.stop === undefined) k.reviewItems = { ...k.reviewItems, stop: false };
    if (own.wiring?.stop === undefined) k.wiring = { ...k.wiring, stop: false };
    // A lite task names no files, so the drift count would call every changed file outside the task.
    if (own.scopeNotes?.drift === undefined) k.scopeNotes = { ...k.scopeNotes, drift: false };
    // Lite has no focus stages, so the Focus tab would stay empty.
    if (own.features?.focus === undefined) k.features = { ...k.features, focus: false };
    // The lite board stays simple: no quick filter row (J4, owner answer 6).
    if (own.board?.quickFilters === undefined) k.board = { ...k.board, quickFilters: false };
    // Nor a Timeline tab (spec section 6: on in full, off in lite).
    if (own.board?.timeline === undefined) k.board = { ...k.board, timeline: false };
  }
  // learning.idleGuardDays is the one row for the idle guard line (0x L2); the old switch off still means off.
  if (own.learning?.idleGuardInfo === false) k.learning = { ...k.learning, idleGuardDays: 0 };
  // The old key names for the areas (IN-8): `modules` and `projectModuleSuggestion` still count when the new key is not set.
  if (own.areas === undefined && own.modules != null) k.areas = own.modules;
  if (own.projectAreaSuggestion === undefined && own.projectModuleSuggestion != null)
    k.projectAreaSuggestion = own.projectModuleSuggestion;
  // IN-5 item 4 (IN-3 owner question 5): an unset timeLog follows dataFolder. Before, a dataFolder moved by hand left
  // the log at scripts/.queue/times.jsonl, so the hooks recreated that folder and the time rows split over two files.
  // An explicit timeLog wins. Friction: none; the same file as before for every project that keeps the default folder.
  if (own.timeLog === undefined && typeof k.dataFolder === 'string' && k.dataFolder) k.timeLog = timeLogIn(k.dataFolder);
  if (own.protectedPaths !== undefined && !Array.isArray(own.protectedPaths))
    k.protectedPaths = require('./mergeGuard.js').resolveProtectedPaths(own.protectedPaths, STANDARD.protectedPaths).list;
  return k;
}

/**
 * Reads queue.config.json (once per process) and merges it with STANDARD. When the file exists but does not parse,
 * the result still holds the defaults (so `ravenseat doctor` and the hooks can run), plus `configError` ({ file, message,
 * line, column }). The CLI stops on it (stopIfConfigUnreadable); the push guard asks or denies the push, migration and
 * deploy shaped commands (lib/configGuard.js). Nothing else may act on such a config as if it were the project's.
 * @param {{ root?: string, fresh?: boolean }} [o]
 */
function config(o = {}) {
  // The cache is kept per QUEUE_CONFIG, QUEUE_ROOT and cwd: in one process they do not change, but test files that
  // share a worker (isolate: false) set their own (test audit 11.12, P1).
  const key = `${process.env.QUEUE_CONFIG ?? ''}\0${process.env.QUEUE_ROOT ?? ''}\0${process.cwd()}`;
  if (buffer && bufferKey === key && !o.fresh && !o.root) return buffer;
  const root = o.root ?? findRoot();
  const file = configFile(root);
  const { own, error } = readConfigFile(file);
  const k = resolveOwn(merge(STANDARD, own), own);
  k.root = root;
  if (error) Object.defineProperty(k, 'configError', { value: error, enumerable: false });
  if (!o.root) (buffer = k), (bufferKey = key);
  return k;
}

/**
 * The CLI message for an unreadable config: the file, the position when known, the parse error and the hint.
 * @param {{ file: string, message: string, line: number|null, column: number|null }} error
 * @returns {string}
 */
function configErrorText(error) {
  const where = error.line ? `${error.file}:${error.line}${error.column ? `:${error.column}` : ''}` : error.file;
  return [
    `STOP: queue.config.json exists but cannot be read: ${where}`,
    `  ${error.message}`,
    '  The queue does not run on the default values instead: they would drop your base branch, gates, migration',
    '  guard and deploy commands. Fix the file (a trailing comma or a missing quote is the usual cause), then run',
    '  `ravenseat doctor` to check it. Until then the push guard asks before every push, migration and deploy command.',
  ].join('\n');
}

/**
 * Stops the process (exit 1, the message on stderr) when queue.config.json exists but does not parse. Called by the
 * CLI entry points (ravenseat.mjs, cli/context.mjs, gates.mjs, push-check.mjs); `ravenseat doctor` and `ravenseat help` are exempt there.
 * @param {object} [k] the configuration (default: config())
 */
function stopIfConfigUnreadable(k = config()) {
  if (!k?.configError) return;
  process.stderr.write(`${configErrorText(k.configError)}\n`);
  process.exit(1);
}

/** Absolute path to the data folder (QUEUE_FOLDER overrides). */
function dataFolder() {
  return process.env.QUEUE_FOLDER ?? path.join(config().root, config().dataFolder);
}

/** The time log's place inside a data folder (repo-relative, forward slashes): the default when timeLog is unset. */
function timeLogIn(folder) {
  return `${String(folder).replace(/\\/g, '/').replace(/\/+$/, '')}/times.jsonl`;
}

/**
 * Doctor's line for a timeLog left behind (IN-5 item 4): the project's config sets timeLog to the old default
 * scripts/.queue/times.jsonl (the example used to write it) while dataFolder points elsewhere, so the time rows go to
 * a folder the project no longer uses. Review M1: with `root`, also an UNSET timeLog whose old file still exists while
 * dataFolder moved: such a project wrote its rows to the old default before item 4 and writes to <dataFolder>/times.jsonl
 * now, so the log is split. Null otherwise: any other explicit value is a choice. Friction: a WARN line only, 0 tokens.
 * @param {object} own the parsed config file
 * @param {string} [root] the project root (main tree); without it only the explicit case is checked
 * @returns {string|null}
 */
function timeLogLeftBehind(own, root) {
  const log = own?.timeLog;
  const folder = own?.dataFolder;
  if (typeof folder !== 'string' || !folder) return null;
  const follows = timeLogIn(folder);
  if (log === undefined) {
    if (!root || follows === STANDARD.timeLog || !fs.existsSync(path.join(root, STANDARD.timeLog))) return null;
    return `the old time log ${STANDARD.timeLog} still exists while the unset timeLog now follows dataFolder to ${follows}: the time rows are split over two files`;
  }
  if (log !== STANDARD.timeLog || follows === log) return null;
  return `timeLog is still ${log} while dataFolder is ${folder}: the time rows go to a folder the project no longer uses`;
}

/** Absolute path to the time log (QUEUE_TIME_LOG overrides). */
function timeLog() {
  return process.env.QUEUE_TIME_LOG ?? path.join(config().root, config().timeLog);
}

/**
 * The resolved module switches: FEATURES merged with `features` from the configuration. Only known keys and real
 * booleans count (an unknown key or a value like "yes" is ignored without an error), and a part ("plans.legal") is
 * off when its parent ("plans") is off.
 * @param {object} [cfg] the configuration (default: config())
 * @returns {Record<string, boolean>}
 */
function features(cfg = config()) {
  const own = isObject(cfg?.features) ? cfg.features : {};
  const out = {};
  for (const [k, v] of Object.entries(FEATURES)) out[k] = typeof own[k] === 'boolean' ? own[k] : v;
  for (const k of Object.keys(out)) {
    const parent = k.includes('.') ? k.slice(0, k.indexOf('.')) : null;
    if (parent && out[parent] === false) out[k] = false;
  }
  return out;
}

/**
 * The board's own switches: STANDARD.board merged with config board and then queue.json `board` (the owner's choice
 * from `ravenseat board-setting` or the gear, which wins). Only the known boolean switches (BOARD_SWITCHES) and real booleans count.
 * @param {object} [cfg] the configuration (default: config())
 * @param {object} [queue] queue.json (its `board` object), or null
 * @returns {{ showCloud: boolean, blockedColumn: boolean }}
 */
const BOARD_SWITCHES = Object.freeze({
  showCloud: 'the Cloud tab on the board (with features.cloud on)',
  blockedColumn: 'the Blocked column on the board (tasks with an open blocker that needs action)',
});
function boardSwitches(cfg = config(), queue = null) {
  const out = {};
  for (const k of Object.keys(BOARD_SWITCHES)) {
    const own = queue?.board?.[k];
    const set = cfg?.board?.[k];
    out[k] = typeof own === 'boolean' ? own : typeof set === 'boolean' ? set : STANDARD.board[k] === true;
  }
  return out;
}

/** The values of board.panelMode (QA-1c Q5); the first is the default. */
const PANEL_MODES = Object.freeze(['float', 'beside']);
/**
 * The side panel's mode on a wide screen: board.panelMode from the configuration when it is one of PANEL_MODES, else
 * the default (float). An unknown value never breaks the board; it falls back to the default.
 * @param {object} [cfg] the configuration (default: config())
 * @returns {'float'|'beside'}
 */
function boardPanelMode(cfg = config()) {
  const v = cfg?.board?.panelMode;
  return PANEL_MODES.includes(v) ? v : STANDARD.board.panelMode;
}

/** The board's display switches (roadmap 0ø J1, J3, J4, J6, J7, GitHub #3), each a plain on/off in queue.config.json board. */
const BOARD_DISPLAY = Object.freeze(['titleCount', 'shortcuts', 'quickFilters', 'palette', 'structuredSearch', 'nextStepHints']);
/**
 * The display switches for the board's state: board.titleCount, .shortcuts, .quickFilters, .palette (J7),
 * .structuredSearch (J6) and .nextStepHints (GitHub #3, the Next step bar's tab hints, off by default) from the
 * configuration (lite already resolved by resolveOwn), each a real boolean or its STANDARD default. Read fresh by the board server,
 * so `settings set` reaches an open board on its next poll.
 * @param {object|null} [cfg] the configuration (default: config())
 * @returns {{ titleCount: boolean, shortcuts: boolean, quickFilters: boolean, palette: boolean, structuredSearch: boolean,
 *   nextStepHints: boolean }}
 */
function boardDisplay(cfg = config()) {
  const out = {};
  for (const k of BOARD_DISPLAY) {
    const v = cfg?.board?.[k];
    out[k] = typeof v === 'boolean' ? v : STANDARD.board[k] === true;
  }
  return out;
}

/** The window choices of board.sinceLastWindow (the same list as lib/awaySummary.js WINDOWS). */
const SINCE_WINDOWS = Object.freeze(['last-seen', '24h', '7d']);
/**
 * "Since you left" on the board (roadmap 3e AW-2): board.sinceLast and board.sinceLastWindow, each a real value or its
 * STANDARD default. Read fresh by GET /api/since, so `settings set` reaches an open board on its next fetch.
 * @param {object|null} [cfg] the configuration (default: config())
 * @returns {{ on: boolean, window: 'last-seen'|'24h'|'7d' }}
 */
function boardSince(cfg = config()) {
  const b = cfg?.board ?? {};
  return {
    on: typeof b.sinceLast === 'boolean' ? b.sinceLast : STANDARD.board.sinceLast,
    window: SINCE_WINDOWS.includes(b.sinceLastWindow) ? b.sinceLastWindow : STANDARD.board.sinceLastWindow,
  };
}

/** The Timeline's row choices (board.timelineRows) and the horizon's bounds in days (board.timelineHorizonDays). */
const TIMELINE_ROWS = Object.freeze(['step', 'project']);
const TIMELINE_HORIZON = Object.freeze({ min: 1, max: 14 });
/**
 * The Timeline tab (roadmap TIDSLINJE T-A): board.timeline, .timelineHorizonDays (a whole number, clamped to 1..14) and
 * .timelineRows, and (T-B) .timelineDrag and .timelineDragPreview, each a real value or its STANDARD default (lite
 * already resolved by resolveOwn). Read fresh by the board server, so `settings set` reaches an open board on its next
 * poll.
 * @param {object|null} [cfg] the configuration (default: config())
 * T-C adds .timelineUncertainty (uncertainty).
 * @returns {{ on: boolean, horizonDays: number, rows: 'step'|'project', drag: boolean, dragPreview: boolean,
 *   uncertainty: boolean }}
 */
function boardTimeline(cfg = config()) {
  const b = isObject(cfg?.board) ? cfg.board : {};
  const h = b.timelineHorizonDays;
  return {
    on: typeof b.timeline === 'boolean' ? b.timeline : STANDARD.board.timeline,
    horizonDays:
      typeof h === 'number' && Number.isFinite(h)
        ? Math.min(TIMELINE_HORIZON.max, Math.max(TIMELINE_HORIZON.min, Math.round(h)))
        : STANDARD.board.timelineHorizonDays,
    rows: TIMELINE_ROWS.includes(b.timelineRows) ? b.timelineRows : STANDARD.board.timelineRows,
    // T-B: the drag for order and its preview (both on by default; a value that is not a boolean is the default).
    drag: typeof b.timelineDrag === 'boolean' ? b.timelineDrag : STANDARD.board.timelineDrag,
    dragPreview: typeof b.timelineDragPreview === 'boolean' ? b.timelineDragPreview : STANDARD.board.timelineDragPreview,
    // T-C: the band per focus step (P50 to P85) and the backtest's precision line (on by default).
    uncertainty: typeof b.timelineUncertainty === 'boolean' ? b.timelineUncertainty : STANDARD.board.timelineUncertainty,
  };
}

/** The highest plans.roadmapFoldAfter (a larger number is taken as this; 0 already means never fold). */
const ROADMAP_FOLD_MAX = 500;
/**
 * The Roadmap settings (plans.* in queue.config.json), each checked on its own: a value of the wrong kind falls back to
 * its default, so a hand-edited file never breaks the board. The board gets this object with /api/plans.
 * @param {object} [cfg] the configuration (default: config())
 * @returns {{ startView: string, roadmapLayout: string, roadmapFoldAfter: number, leadFromDocument: boolean,
 *   searchDocuments: boolean, inboxTriage: string, inboxAutoApply: boolean, decisionNote: boolean, readyCheck: string,
 *   checkpoint: string }}
 */
function plansView(cfg = config()) {
  const own = isObject(cfg?.plans) ? cfg.plans : {};
  const std = STANDARD.plans;
  const fold = own.roadmapFoldAfter;
  return {
    startView: ['roadmap', 'overview', 'list'].includes(own.startView) ? own.startView : std.startView,
    roadmapLayout: ['auto', 'columns', 'list'].includes(own.roadmapLayout) ? own.roadmapLayout : std.roadmapLayout,
    roadmapFoldAfter:
      Number.isInteger(fold) && fold >= 0 ? Math.min(fold, ROADMAP_FOLD_MAX) : std.roadmapFoldAfter,
    leadFromDocument: typeof own.leadFromDocument === 'boolean' ? own.leadFromDocument : std.leadFromDocument,
    searchDocuments: typeof own.searchDocuments === 'boolean' ? own.searchDocuments : std.searchDocuments,
    inboxTriage: ['on-request', 'idle', 'off'].includes(own.inboxTriage) ? own.inboxTriage : std.inboxTriage,
    // only a real true turns it on: anything else keeps the owner confirming each proposal
    inboxAutoApply: own.inboxAutoApply === true,
    // PG-1/PG-3 (lib/planGate.js gateSetup has the same fallbacks): part of the board's cache key, so a change shows
    decisionNote: typeof own.decisionNote === 'boolean' ? own.decisionNote : std.decisionNote,
    readyCheck: ['off', 'advisory', 'block'].includes(own.readyCheck) ? own.readyCheck : std.readyCheck,
    // PG-4 (lib/checkpoint.js checkpointSetup has the same fallback)
    checkpoint: ['off', 'offer', 'always'].includes(own.checkpoint) ? own.checkpoint : std.checkpoint,
    // PG-6 (lib/planPostCheck.js postCheckSetup has the same fallback): on unless a real false
    postCheck: typeof own.postCheck === 'boolean' ? own.postCheck : std.postCheck,
    // TOL-1 (lib/planTolerance.js toleranceSetup has the fallback): a factor of 0 or more, 0 is off
    tolerance: require('./planTolerance.js').toleranceSetup({ plans: own }).factor,
    // PG-7 (lib/devilsAdvocate.js setup): only a real true turns it on, since a run costs an agent
    devilsAdvocate: own.devilsAdvocate === true,
  };
}

/** Is the module on? An unknown name is off. */
function featureOn(name, cfg) {
  return features(cfg)[name] === true;
}

/** The answer a switched-off module's command gives: "Cloud is off (features.cloud in queue.config.json)." */
function featureOffText(name) {
  const label = name.charAt(0).toUpperCase() + name.slice(1);
  return `${label} is off (features.${name} in queue.config.json).`;
}

module.exports = {
  STANDARD,
  FEATURES,
  merge,
  resolveOwn,
  findRoot,
  configFile,
  config,
  parseConfigText,
  parseErrorPosition,
  readConfigFile,
  duplicateTopLevelKeys,
  configErrorText,
  stopIfConfigUnreadable,
  dataFolder,
  timeLog,
  timeLogIn,
  timeLogLeftBehind,
  features,
  featureOn,
  featureOffText,
  BOARD_SWITCHES,
  boardSwitches,
  PANEL_MODES,
  boardPanelMode,
  BOARD_DISPLAY,
  boardDisplay,
  SINCE_WINDOWS,
  boardSince,
  boardTimeline,
  plansView,
};
