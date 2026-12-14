# Changelog

All notable changes to Ravenseat (called `cq` up to 0.8.23, and claude-code-queue before that). The version is in
`plugin/.claude-plugin/plugin.json` and `package.json`.

## Unreleased

### Added
- Turns and tools counts whole Reads of saved tool outputs, and the read guard logs each with its size (measurement only).

### Changed
- The gate evidence lock is held only while a run opens its window and records, so a short receive gate no longer waits for a long full run. Another run's sealed write counts only when the OS confirms its writer runs this install's gates or CLI script; a write from another install means "no evidence, run again", never red.
- Test files remove their temp folders, and a test run first sweeps our test folders older than one day.
- A fix round's read-first list starts with the files its findings name and leaves out the gate commands and the files named only in the gate log tail; first-round lists are unchanged.
- Merge folds changelog fragments without their task ids, and leaves a fragment that looks like behind-the-scenes work in changelog.d/ for the release step instead of folding it.

### Fixed
- The owner-wait tests start every command with an explicit clean environment, and a failing pulse names its exit code and output.
- OWNER FIRST no longer holds queue steps for queued task notifications, agent hand-backs or scheduled prompts; a removed queued message is matched by its text.
- OWNER FIRST no longer lets a system message's dequeue or remove take a waiting owner message, and loop prompts (`pulse-check --until`) never hold queue steps.
- The merge's user-work check ignores letter case only on Windows and macOS, so on Linux two paths that differ only in case no longer block a batch merge.
- The quick gate leaves out red-team files and picks a folder-reading test only for a change in a folder it reads.
- A refused second receive no longer deletes the running receive's review package.
- `receive --rerun-gates` always runs the gates anew and says when no new result came.
- `merge --batch` stops on staged or uncommitted work before any gate and before its fast-forward.
- The full suite no longer runs the consistency and light red-team files twice, and the quick gate now skips the slow files it says it skips.
- A receive gate with an unknown test count or with e2e files no longer takes the fast lane; cost reports skip a transcript that was only partly read.
- The slow-file list keeps a listed file that has too few representative rows, at its listed median.
- `ravenseat capacity` and fill now show Claude's own 7-day percent and reset from the status line, fall back to a clearly marked estimate, and no longer assume every user resets on Tuesday.
- A delivered track frees its run slot while its receive gate runs; only a merge keeps one.
- A bonus edit no longer asks for a new triage or plan review; a plan note that names a file path is kept.
- the board no longer lists files the grant decision allows as owner-needed, and shows each automatic file grant under "Decided for you" with its reason and an undo command.
- a task run in Codex or Antigravity (a client that reports no token use) shows its cost as "not measured" in set done, cost, cost --by-model, calibrate and info, is never stored as $0, and no longer pulls the class medians or the USD per merged change down.
- merge reads gate history in order, so an older receive deferral no longer cancels the gate run after a newer time-out; batch merge reads deferrals only from the evidence store, and a deferred or timed-out receive keeps an open gate-red block open.
- the wait mode's hard cap counts gate time, not time queued for the gate slot (a merge was ended at 6300 s after a green gate); merge reuse counts non-Node manifests as an overlap; kickstart proposes a targeted Jest quick gate (`--changedSince {base}`).

### Hardened
- a guard test stops lock code from reading the holder from the first token, so an unreadable newer token cannot hide a live holder (GATE-5).

## 0.27.0 (2026-12-13)

### Added
- The full test run writes a live failure log, and the red gate digest starts with a KIND line (LOG-FULL-1).
- A soft checkpoint for long tracks (`trackContext.softK`, `trackContext.softTurns`, off by default) gives one reminder to commit and hand over before the slow tail (CTX-SOFT-1).

### Changed
- Ravenseat's client test fixtures moved out of plugin/ to tests/fixtures/clients/; a guard keeps tests, fixtures, new media and size growth out of the plugin install.
- Merge tests the merged result once in a staging copy before the base moves, and green needs that run's own evidence; the separate tip run is gone (MERGE-ONCE-1).
- A run slot counts only work that runs: a review task whose reviewers answered is set aside, a merge --batch holds one slot, and a hung receive or merge run is shown and blocked (SLOT-FREE-2).
- Small receive gates take a fast lane with gate slots of their own, though they still wait while a same-project run holds the evidence lock; receive shows run time apart from the waits, and pulse-check counts receives that wait (GATE-FASTLANE-1).
- test:changed runs only the moved test files and the consistency tests when vitest.config.mjs or test-pools.mjs only moves files between pools, and nothing extra for a version-only package.json change (TC-CONFIG-1).
- Heavy E2E test files (median 45 s or more) run in CI, not in the local full suite; `RAVENSEAT_FULL_E2E=1` includes them locally (HEAVY-CI-1).
- merge --batch of quick-class tracks runs the quick gate set when CI proves the push, and the culprit search uses the same set (BATCH-QUICK-1).
- Merge honours a quick gate receive deferred on the same tip and gate setup; the base stays unverified until the pre-push gate (DEFER-MERGE-1).
- Tracks write changelog.d/<id>.md and merge folds the task's own fragment into CHANGELOG.md, so no task owns CHANGELOG.md (CHANGELOG-FRAG-1).

### Fixed
- A full run that is red only on Vitest worker RPC timeouts runs once more instead of going red (GATE-RPC-1).
- A fast-lane gate that reaches its cap runs again in the normal lane instead of ending as a timeout (GATE-FASTLANE-1).
- `npx vitest run` works in a track worktree started from a lower-case drive letter (WT-VITEST-1).
- A fast-lane gate's budget ceilings follow the lane cap, a shorter --timeout-sec ends as a timeout instead of a rerun, and the clean copy is removed before the rerun (GATE-FASTLANE-1).
- merge --batch folds each task's changelog fragment, a failed fold rolls back cleanly, and the batch culprit search no longer passes a broken base (BATCH-QUICK-1, CHANGELOG-FRAG-1).
- A merge stops before anything is touched when the main checkout has staged changes or uncommitted work in a file the merge changes, also with the merged-tree gate (MERGE-ONCE-1).
- A running merge --batch holds exactly one run slot, a solo merge behind it waits, and tasks the owner holds are not named in HUNG lines (SLOT-FREE-2).

### Hardened
- Merge reads a receive gate deferral only from Ravenseat's evidence store, and the changelog fold takes only the task's own fragment from the tip and refuses symlinks (DEFER-MERGE-1, CHANGELOG-FRAG-1).

## 0.26.1 (2026-12-13)

### Changed
- A clean merge whose track files did not change on the base (and no manifest, lockfile or tool config changed there) reuses the tip's green gate instead of testing again, unless the last base check was red or unverified; merge also uses the track's class gate list, as receive does (MERGE-REUSE-1).
- `gates.raisePaths` names the paths that raise a track to the D+ gate when `protectedPaths` covers most of the code; the merge guard still reads `protectedPaths` (RAISE-1).
- `depends_on` can name a task in another repo's queue (`repo:id`, the new `repos` setting), read only (XREPO-DEP-1).

## 0.26.0 (2026-12-12)

This release is mostly about the internal development tests and the safety around merging and pushing. The dev tests were improved and moved out of the shipped plugin into the repo's own tests folder, so the plugin folder is about 36 % smaller (19.3 MB to 12.3 MB). The merge logic and the gate queue are sturdier, with batch merges that keep every solo check, gate time limits sized from measured runs, and a red base that stays red until it is fixed. The push and agent guards are tighter, and the context restored after a compaction fits Claude Code's limit and now also works for tracks.

### Hardened
- Doctor also finds PermissionRequest hooks in user and managed settings that could answer Ravenseat's questions (EX-S1).
- The main session's gh-write ask also catches a GitHub write at the start of a $( ) or backtick body (pinned by tests; closed earlier) (EX-S1).
- A new hook (hook-owner-first.mjs) holds back queue steps (fill, start, merge, receive, resume, approve, triage, batch pack, wait) and track, reviewer and triage agent starts while an owner message has no answer in the main session; `RAVENSEAT_OWNER_FIRST=off` turns it off (OWNER-FIRST).
- A task in review holds its run slot until merged (`limits.reviewTakesSlot`), resolve closes an answered question block, pulse-check lists idle review tasks, and the merge guard only warns on a test file under a protected folder (REVIEW-PILE).
- A quick gate's time limit is sized only from rows gates.mjs measured itself (gate-budget-runs.jsonl), takes a pick only from the exact test:changed: prefix, and its lease ceiling follows the granted budget; queue agents cannot write that history (GT-1b).
- AGENTS.md, .agents/, .cursor/, .codex/ and .github/copilot-instructions.md are protected paths by default, so a track that changes them without owning them stops at the merge guard (TTM-3).
- `merge --batch` applies the solo merge's guards to each task (git identity, helper paths, hotspots, deny reasons, owner rows); a task any of them refuses is merged alone (RV-BM1).
- The permission rule generator refuses an allow or gate command that starts with `VAR=val` or names a forbidden program by its path (RV-SMALL).
- The owner-first, dialog and read guard hooks exit at once in a project with no queue.json yet; the read guard decides main session before loading its modules, and owner-first reads the last 256 KB of the transcript, not 3 MB (U3).
- Every PreToolUse hook exits with no answer outside a Ravenseat project before loading any module but a builtin-only check, so a broken install cannot block calls in other projects (Q-U3).
- `git push --tags` with refspecs only adds its question: a branch delete stays denied, another branch gets its own rule, tracking check and secret question, and the dialog names what is pushed (V1).
- A mixed push of the base and another branch (`git push origin main feat`) gets every base check (push-check verdict, tracking, secrets, batch, owner mode), and the dialog names the base (V1).
- The user's own subagents (not guarded by default) get the main session's rules: overrides, GitHub writes and control file writes ask, an allowed branch gets the tracking check and secret question, and pushing the base stays denied, also beside a detached HEAD (V1).
- The read guard keeps privatePaths `read: false` closed in a project set up before its queue.json exists (V1).

### Changed
- `/decide` applies a whole round of answers in one call (`ravenseat decide --apply <file> --by owner`), so the owner gets one permission dialog per round that lists the ids and answers; add-to-queue adds an intake with one `add --file` (PERM-10).
- The ask, triage, researcher, reviewer-light, reviewer-docs and reviewer-gap agents run on Sonnet; tracks and the judging reviewers stay on Opus, and `models` in queue.config.json still overrides either (U1).
- The compaction focus adds one line: session state (branch, failing tests, worktrees) goes to the handover note, never into memory (U5).
- OWNER-ACK (a receipt line forced before the first tool call after each owner message) is off by default; `ownerQuestions.ack true` turns it on (Q-U1).
- The main session's plain push of another branch asks instead of being denied (`push.otherBranches`, default `ask`), and `git push --tags` asks under `push.tagAsk`, now on by default; force pushes, base deletes and every agent push stay denied (Q-U2).
- The agent guards apply by default to the queue's own agents only (track, track-d, reviewers, triage, ask, researcher); `agentGuard.enabled true` guards every subagent again (Q-U2).
- Setup no longer copies the plugin docs into the project, only the mission template; an old copy is left alone (SETUP-SRC-2).
- The `N waiting on you` line in pulse and receive comes only when the set of open owner questions changed, again after compaction; `ownerQuestions.reminder full` keeps it every round (OQ-QUIET).
- A quick gate run through a wrapper script that declares its file flag (`// gate-file-rerun: --files`, as scripts/test-changed.mjs) reruns only its red test files through the wrapper, and `test-changed --gate --files a b` runs only those files (QUICK-FAIL-2).
- approvals.ask is off by default: the main session's overrides and control file writes no longer open a dialog unless you turn it on (settings set approvals.ask on); queue agents stay denied, and GitHub writes and owner-mode pushes still ask.
- Every track class, D and D+ included, delivers after its precheck, done command and targeted tests; receive runs the quick gate (TPL-1).
- `ravenseat heavy` prints a short form of the output (failing tests, errors and one summary line with the log path); `--verbose` prints it all (OUT-TRIM-1).
- The pulse reads the time log once, from a saved offset, and reads only the head of a transcript for its label (PULSE-PARSE).
- The FAQ says how to keep the machine awake during a night run: lid open, Claude Code's `/config` where it has a keep-awake option, or the system's own tool (KW-1).
- `npm test` runs the consistency tests first and stops on red, then the rest with no bail, longest files first (CONSIST-PHASE-1).
- The push guard lets a track on a batch branch add files for the started tasks of that batch, never for a proposed or waiting task (RV-OF1).
- The parallel-wave skill is a core with references read on need; the core names the full-gate push rule and says to read the push reference before every push and the review reference before the first review of a session (SKILL-SLIM-1, SKILL-SLIM-1-RV1).
- The quick gate receive and merge run on one track can follow its risk class (`gates.byClass`, default off); a track whose diff touches a protected path runs the D+ list, and `test-changed --unit-only` runs changed tests, their unit neighbors and the consistency set (GL-6).

### Added
- After a compaction the orchestrator gets the shell and git rules, a snapshot taken just before it (git status, active runs, last commits) and the owner's last 5 messages verbatim and redacted; a queue track gets its task, files, acceptance, git status and last commits (U5).
- Every track mission ends with an 8-line checklist: owned files, what not to change, the acceptance criteria and the verify command (U5).
- A track that writes source before reading any of its mission's must-read files gets one soft "Read <file> before you change source." line, never a deny (U5).
- A clear request in the owner's own words (add to the queue, next wave, what waits on me, review X for security, open the board; English and Norwegian) gets one line naming the matching skill, once per skill per session, never in quiet guidance (U5).
- **Fold at add, at fill and at fix rounds** behind `fold.auto` (off by default): close fits fold in as parts, weaker fits are a suggestion, a running task is waited for, deferred LOWs ride the fix round.
- A handover can carry "Ruled out" lines, and the next round sees them (EX-S1).
- `ravenseat relay <id> "<line>" --by owner` carries an owner decision to a running track with the mark of its current round, so the track reads it as the owner's word (RELAY-1).
- kickstart and the checks scan read workspace layouts (pnpm, npm, yarn, Nx, Turborepo) and list packages with their scripts (TTM-4).
- `ravenseat wait --pulse`: a background wait that wakes the orchestrator only when the pulse finds work (a delivery, a finished run, a package without reviewers, a new owner question, a stuck run), so a timed pulse prompt is no longer needed (WAIT-PULSE).
- Board: cards slide to their new place when the queue changes, with a Board animations switch in Chat and board (reduced motion always wins).
- sharedLinks accepts `*` paths such as `packages/*/node_modules`, and `ravenseat doctor` gives a pnpm worktree tip (TTM-6).
- `ravenseat audit init|next|record|resume|diff|report|sarif`: a periodic, resumable audit over the whole repo with the versioned security checklist (8 sections, CWE and ASVS per item); confirmed findings also land in the finding log as stage audit (AU-2).
- `/ravenseat:review audit <area|all>` drives `ravenseat audit` end to end: threat model first, a verdict for every checklist item per unit from reviewer-area, a fresh challenger on every confirmed HIGH and MEDIUM finding, then the review's one question and its fix tasks, gates and owner questions; Cloudflare wording credited in NOTICE (AU-3).
- `ravenseat gates --in <id>` runs the gates in that task's worktree from any folder of the project, and `ravenseat test <id> <files>` runs tests.runFiles on named test files there in a heavy slot; no `cd` or raw `npx` first (PERM-2).
- A quick gate's time limit follows its pick: pick size x the p90 seconds per file from test-runs.jsonl, or the full-suite budget for a FULL pick, between the run's own limit and gates.budgetCeilingSec (5400 s), said in one GATE BUDGET line before the tests start (gates.dynamicBudget, GT-1).
- gateQueue.priority (classes, merge-first, fifo): merge-first serves merges, base gates and receives before track runs and keeps the slot wait out of the run's time budget; a merge gate whose slot wait ran out is NOT RUN, never a fix round (GQ-PRIO).
- `ravenseat fold --suggest` shows which waiting tasks would fold into another waiting task, with band and reason; it changes nothing (FOLD-1).
- Flaky-test quarantine (`gates.quarantine`, off by default): a gate red only in owner-listed test files, each with reason and expiry, ends green with a note (FLAKY-Q).
- `merge --batch --plan` weighs the batch against solo quick gates (picks from receive's gate log, run times from test-runs.jsonl) and prints one BATCH or SOLO verdict; a pick under 20 % merges solo, and the pulse names a batch that pays (MB-1).
- The pulse can merge waiting tasks itself when more than merge.autoBatch are ready (off by default for now): one locked run plans, merges the batch, then the cost-solo tasks in order; a PARTIAL that a later round replaced now says receive first (AUTO-BATCH).
- `ravenseat setup --settings` writes the permission rules of the Permission prompts switches into .claude/settings.local.json, removes only what it recorded, and offers old hand rules for adoption (`--adopt-permissions`) (PERM-5).
- `settings set permissions.*` (and the board's switch) syncs those rules in the same call and puts the switch back if the sync fails; turning a switch on from the Claude Code session asks you, also with approvals.ask off (rule permission-grant, PERM-6).
- add and start check a mission's "Owned files:" statement against owned_files (planChecks.ownershipProse: warn, refuse or off), and the mission-path warning skips paths owned by suffix, gitignored paths, Source paragraphs and inline "Do NOT touch" sentences, naming at most 3 (OWN-1).
- `merge.autoAgreed` (default on): a PARTIAL delivery of agreed work merges its finished part as partial-auto and stays in review, a track may add its own test files and the files its mission names by folder and name (never the grant, guard or config modules), and a track's small technical question is its own to decide; push still needs the owner (AUTO-MERGE-1).

### Fixed
- The Antigravity hook plan checks that a path is absolute by the target platform's rules, so a Windows plan built on Linux or macOS takes its `C:\` paths (CI-c601ea1).
- `receive` and `merge` with and without `--scratchpad` now attach to one run instead of starting a second that waits on the first (GL-2).
- The stuck sweep starts at most one receive per sweep and none for a task that already has a live receive (GL-2).
- Finished wait-mode runs are kept 12 hours instead of 3 days, and the run folder is swept at most every 15 minutes (GL-2).
- A process register row written before the last boot is cleared even when its pid has been reused (GL-2).
- `receive` and `merge` calls that differ only in an argument with a slash get their own run again; only the `--scratchpad` value is left out of the run key, and the stuck sweep counts receives already running toward its one-per-sweep limit (GL-2b).
- Atomic writes in the status line, hooks and helpers now use a unique tmp name and remove it when the rename fails, so parallel writers on Windows no longer leave `*.json.*.tmp` files in the data folder (GL-3).
- A red `--quick` gate whose failing test files are not known no longer reruns a heavy command (first run 60 s or more) whole with a fresh budget (only its red files, at most `gates.flakyRerunMaxFiles`); a cheap one such as a linter keeps its one flaky rerun, and a rerun's seconds are in the gate row as `rerun_durations` (GL-1, GL-1b).
- The gate queue weighs the longest of the last 8 complete runs of a kind (no time-out, stall or fail-fast run), so one short run no longer switches the queue off for the next heavy runs (GL-1).
- A red gate's error line is never a passing check-mark line (also as the last-line fallback or behind a cursor code), and node --test's "✖ failing tests:" header of a todo test no longer hides the real failure of `node scripts/test-phases.mjs` (GL-1).
- The example config no longer pins `agentGuard.enabled true`, so a new project gets the Q-U2 default (V1).
- OWNER-FIRST no longer drops a second queued owner message when the first one comes in mid-turn, and it finds the queue from a linked worktree (V1).
- When the configured board port is taken, every port tried is checked for a board of this queue, so a second board no longer starts beside the first, and the scan ends at port 65535 with a message instead of a crash (V4).
- A decision card marked Seen shows again when a newer tool refusal or failure arrives, a new SILENT or SPINNING spell begins, or a stop such as gate-red comes back in a later attempt (V4).
- The context added after a compaction stays under Claude Code's 10,000-character limit, with the shell and git bullets, snapshot and owner messages before the queue view, so the view is trimmed first and nothing is cut silently (V3).
- A subagent track that compacts no longer overwrites the orchestrator's snapshot, gets its own track block instead of the orchestrator's resume, and leaves the orchestrator's wind-down alone (V3).
- The read-first reminder no longer fires on every track for the template's `<folder>/context-pack.md`, keeps `path` § N suffixes and paths with spaces, matches absolute against relative paths, says its line once under parallel writes, and its markers are swept after 7 days (V3).
- A fix round's closing checklist keeps the base task's owned files, acceptance and done command, and it names the test command from `tests.runFiles` (none guessed when unset, none for class U) (V3).
- Two compactions at once no longer lose a session's snapshot: it is written under the store lock (V3).
- A gate run whose slot wait ends at its time budget (gateQueue.maxWaitMin 0) now names that budget, not "maxWaitMin (0 min)" (V2).
- A stalled gate step is now unverified in receive, merge and merge --batch (exit 3, named in timed_out_gates), and a silent step that keeps using CPU is no longer stopped as STALLED (RV-GWD).
- A red quick gate names every failing test file (or "not known"), reruns only those files, and logs them in test-runs.jsonl (QUICK-FAIL, FR-26).
- `ravenseat heavy` refuses a program path that does not exist (exit 127, no slot taken), and a command the shell could not start never ends green (HEAVY-EXIT).
- The dialog alert watches the main session for a main-session guard ask, and a dialog that opens while the waiter exits is still watched (RV-AUTO3).
- `rescue off` ends only the rescue loop, not another live away loop (RV-SMALL).
- `ravenseat setup` in the plugin source repo copies no docs or CLAUDE.queue.md and says so in one line (SETUP-SRC, FR-44).
- A new lite config gets the lite defaults and macOS keeps its load guard default: the example config no longer pins gitSurface, wiring, reviewItems, scopeNotes.drift, features.focus or the loadGuard memory limits (U1).
- `ravenseat setup` starts a new config with the folder name and no sample area or "Example rule" architecture rule, accepts `--root .ravenseat`, and expands monorepo `packages/*` when it detects the checks (U1).
- The mission template says one command per call for commits (as CLAUDE.queue.md does), names the project's own test command instead of vitest, and writes paths with forward slashes; the setup skill's smoke test adds its demo task from a file, which also works in PowerShell (U1).
- The test count and the "no tests ran" note read dotnet test, Maven, PHPUnit and Gradle (with testLogging) output, so the light review no longer runs on every .NET, Java or PHP task (U1).
- Kickstart and setup find the gates of Go (`go vet`, `go test ./...`), Rust (`cargo test`) and .NET (`dotnet test`) projects, and prepare-track warns about a missing node_modules only where a package.json is (U1).
- The board's state poll no longer parses queue.json when nothing changed, and its kickstart and checks reads run only when their inputs move (or every 10 minutes) (U4).
- The board takes the next free port when board.port is held by another program and prints it; a board already on the port still gives the old answer (U4).
- The board updates the age text on Review and Done cards in place instead of rebuilding them every minute (U4).
- "Seen" on a stuck decision card is recorded (`decide --seen <id> --by owner`), so the card stays out of `decide` and the board until its facts change, and `decide --apply-recommended --ids all` marks Seen cards instead of refusing them (U4).
- `guidance: quiet` now hides every advice and status INFO row in `doctor` (and the settings advice), keeping FAIL, WARN problems and the safety rows (secrets, guards, hooks) (U4).
- An owner-question block from a fix cap, a plateau or a broken gate now closes when its question is answered (U2).
- A track-question block with unfilled free text stays open when only its registered questions are answered (U2).
- A red base whose fix task is already done is checked again at the next merge, and a still-red base gets a new fix task (U2).
- The red base's fix task starts through the night pause, the daily budget and wind-down; load and machine limits still apply (U2).
- The board's requeue changes nothing when the task is no longer running (`set --expect-status`), and pause, continue and lane moves are recorded as the owner's (U2).
- A board answer sent while leaving the page is kept and sent again on the next load when it was not saved (U2).
- The auto batch takes back its memory when its run could not be started, so the next pulse tries again (U2).
- Five small state files are written atomically, and a refused rename is retried for about 3 s instead of 0.8 s (U2).
- A gate slot wait no longer counts against the run's time budget with any `gateQueue.priority`, not only merge-first (U2).
- The dialog guard lets `$(`, backticks and `<<` inside single quotes through (literal in bash); real substitution, a backtick in double quotes and real heredocs are still denied (U3).
- The main-session shell rule no longer takes `sc query` in Bash for Set-Content, and lets a redirect into the session scratchpad through; redirects into project files are still denied (U3).
- A lost dequeue event holds queue steps for at most 10 min (was 60), and a message that came in mid-turn clears it at once (U3).
- OWNER-ACK fails open with one stderr line when the temp folder cannot be written, instead of denying every call (U3).
- The push guard exits only after its answer is written, so Windows no longer cuts a decision off (U3).
- The `N waiting on you` context line comes only when the set of waiting ids changed in the session, and a context-size warning once per threshold (U3).
- The dialog alert runs only in a session that runs the queue (orchestrator or a running task), and its waiter lives at most 2 h (U3).
- A recheck of a red base whose fix task is done that does not complete keeps the base red instead of unverified (V2).
- `ravenseat fill` in wind-down starts the red base's fix task, as start, next and pulse-check already did (V2).
- A normal task that cannot start in the night or past the budget no longer pushes the red base's fix task out of its slot, and a follow-up base fix task keeps the normal start limits (V2).
- pulse-check stops saying RESUME once a receive ran after an answered owner question, and an older owner-question block without registered questions gets its RESUME (V2).
- The kill cap of a gate run counts up to three waits, and `gateQueue.maxWaitMin` 0 as a wait up to the run's budget (V2).
- Tasks that wait in review (on the owner, a block or their merge turn) no longer hold a run slot; a task with live work keeps it.

## 0.25.0 (2026-12-10)

### Added
- Away mode: a guard ask in the main session becomes a deny plus a queued owner question (`ask-<n>`), and `away apply` runs only the exact lines the owner approved (AUTO-2).
- A desktop alert when a permission prompt has waited past `notify.afterMin`, once per wait (AUTO-3).
- `ravenseat merge --batch` packs review-ready tasks onto one chain, gates it once and fast-forwards the base (BM-2).
- `ravenseat update check` looks for a new plugin version now, and the pulse names a new version once with the steps (FX-7).
- `ravenseat add` and `edit --files` expand a glob in owned_files to the exact tracked paths and refuse a glob that matches none (OWN-3).
- A rescue pulse: when the queue looks stalled, `pulse-check` and the after-compact text offer `ravenseat rescue on` once per stall; `rescue on|off|status` prints the `/loop` line and CronCreate prompt for docs/pulse-checklist.md and starts nothing (RESCUE-1).
- Next and start hold new tracks under a free-disk floor (loadGuard.minFreeDiskGb, default 5 GB), heavy runs get their own TEMP folder, and doctor shows free disk (FR-22).

### Changed
- Test pick: a test file named only in a comment of another test file is no longer an edge, and a `// test-pick: stop at <names> (<reason>)` line stops the pick from following names a test only judges; imports are always followed, and a marker without a reason does nothing (TSTL-2).
- Owned files: `add` warns about a task with no owned_files with a ready --files suggestion, a track adds free files after start with `edit <id> --add-files`, and receive prints one owner command for unowned protected paths (OF-1, FR-40).

### Fixed
- `pulse-check` says a finished wait-mode run once, and a track waiting in the gate queue is WAITING, not GONE (PULSE-NOISE).
- A red full run keeps its failing test files when npm prints its update notice after the vitest summary.
- A receive gate that runs out of time is a timeout, not a red that starts a fix round, and receive gates run one at a time (RCV-1).
- A main-session guard prompt is no longer booked as a wait on every running agent (PL-FINDING-9, AUTO-2).

### Hardened
- The push guard treats an abbreviated `--upload-pack`, `--receive-pack` or `--exec`, also after a bare `--`, as a program option (PERM-4c).
- A gate step with no output for `gates.noProgressMin` minutes (10 by default, 0 = off) is stopped as STALLED, not completed and not red, and its gate slot is freed (GATE-WD).

## 0.24.0 (2026-12-09)

### Added
- **The main session's own permission prompts are counted: hook-approval-wait.mjs writes one `permission-prompt` time log row (tool, first command word, permission mode, time; never arguments, paths or prompt text), and `ravenseat stats prompts` shows prompts per hour of main-session work, per tool and first word (PERM-1).**
- **Settings has a Permission prompts category: the master switch `permissions.enabled` and six group switches (`queueRead`, `queueWork`, `gitLocal`, `folders`, `checkpoints`, `tests`), saved only for you in queue.json, all on but `tests`; turning `checkpoints` off counts as a weakened guard; rows only, nothing reads them yet (PERM-3).**
- **Plan tolerance: a plan in flight that reaches `plans.tolerance` (default 1.5) x its size in tracks, or x the median cost of done plans of its size, asks the owner once `TOL-<plan>` (continue and raise the size, cut scope, or stop); its unstarted tasks wait on the answer (TOL-1).**
- **`ravenseat guards prove <G-n>` breaks a gate guard's code on purpose in a throwaway copy of HEAD (its gate task's fix undone, or the patch the entry names) and records CATCHES, PARTIAL or BLIND in the time log (measures.proof); a BLIND guard gets a Checks card; the copy is always removed (GP-1).**
- **Statistics has an Efficiency block and `ravenseat cost` its Efficiency lines, from one lib function: cost per accepted task (all in and the direct median, $ at list price with tokens), first pass, right first time, lead time, orchestration overhead ("no session rows yet" without them), owner interventions per task, reviewer hit rate, the build/review/fix split and the unlinked share on its own line, each with a "?" help (EFF-0b).**
- **`ravenseat settings advise` and /ravenseat:tune suggest settings from the machine and project, one at a time with a recommendation (ST-1).**
- **The audit format contract (`lib/auditLedger.js`, pure, no command yet): unit ids `<lens>:<part>:<SECTION>` and a `tree` hash of the unit's git blobs, the eight unit states with their rules, item verdicts, the finding record (CWE, checklist item, file:line trace and evidence required; severity only on confirmed) with a source-derived fingerprint, the run diff (new, still open, fixed only after a re-check, not re-checked) and a SARIF 2.1.0 export with its validator (AU-1).**
- **`ravenseat doctor` names a missing status line (needed for session rows and the orchestrator's own cost) in one INFO row with the exact setting; it changes no settings (EFF-0a).**
- **Stuck sweep: pulse-check finds what hangs and fixes the safe cases by itself, once each (receive a waiting delivery, rerun an unverified base gate, clear a CI red that is green again, base fix task first, resume a silent track, move a dependency off a cancelled task); other commands run a throttled check and say when the pulse has stopped; every fix is logged and has a stuck.<state> switch (JAM-9).**
- **Each task records which rules produced it: `rules` {plugin version, mission template and agent file git blob ids, model} at receive and set done; no prompt text (VER-1).**
- **`ravenseat doctor` shows which MCP servers add instructions to every agent turn and about how large they are, in one INFO row `mcp-instructions` (TOK-2).**
- **Rule generator for the Permission prompts switches: lib/permissionRules.js `rulesFor` builds the allow rules, ask rules and additional working folders per group in both Bash and PowerShell form, drops any allow that runs any code or that the broad-permissions check flags, and gives nothing with the master switch off (PERM-4).**

### Changed
- A FLAKY test file line says "(changed by this track)" when the file is in the track's own diff, and that a fix round should look at it; still green (FLK-2).
- The mission template asks for one `Not run: <check> (<reason>)` line per check a track could not run, never reported as passed (KEEL-1).
- The rule inventory in orchestration.md says for each rule what it prevents and when it can be removed (RULE-1).

### Fixed
- **Reviewer agents and agents with a lowercase task id get their task's cost again, and a helper is never linked to a task by a later message (EFF-0a).**
- Gate locks: a run never holds a machine gate slot while it waits for its project's evidence lock, the evidence lock has a heartbeat and a live holder is never taken over, a holder that loses its slot ends not completed, and a short targeted `ravenseat heavy` test run gets a fast lane instead of waiting behind quick or full gates.
- **Every child a merge, receive or `machine --measure` step starts has a time cap: a migration push that hangs stops at `migrations.pushTimeoutSec` (300 s) with a resumable merge, and the measuring runs get baseGate.timeoutSec x 2 (LH-T3).**

### Hardened
- `ravenseat limit` refuses maxConcurrent, maxDPlus, maxPerDomain or maxReview below what is in use now, with the numbers and the confirm command (--below-use) (LIM-1).
- A standing guard test fails on a new wait without a deadline, a child process without a timeout, or a lock without a wait bound or stale detection; today's known places are listed in wait-bounds.json (LH-T5).
- The test run starts from one hermetic environment: vitest.config.mjs removes inherited RAVENSEAT_*, QUEUE_* and CLAUDE_* variables except a short allow-list and fixes the time zone, so a test child never sees a calling gate or track run's state (TSTL-3).

## 0.23.3 (2026-12-08)

### Changed
- The quick-gate test pick counts a listing only when it can see the repo: a test that lists a temp folder it made, a source that lists only code files, a run-time folder or untracked files no longer pulls in most of the suite for an added data file (TSTL-1).

## 0.23.2 (2026-12-08)

### Changed
- Track agents (track, track-d) list the Code Mode tools `REPL` and `Poll`, so a track can use Code Mode; reviewers stay read-only (GitHub #7).

## 0.23.1 (2026-12-08)

### Added
- `usageLimit.scope: "account"`: a launcher names the account a track runs on, and that account's usage limit pauses only it (the launcher gets `paused_accounts`); the default `queue` keeps the old rule (UL-2, GitHub #5).

### Fixed
- Windows CI: the git test template and the odd-path red-team test (RT-20) work in short 8.3 temp paths with non-ASCII names.

## 0.23.0 (2026-12-08)

**Headless seams (per-task model and effort, merge_waiting_on, versioned time-log rows, merge hooks, tracks.launch and run --once) and fixes for GitHub issues #5 to #10 (usage limits, approval cards, opt-in cloud auto-send, cloud collect, tool-trouble cards, Code Mode warning).**

### Added
- `ravenseat run --once`: one unattended tick (receive, optional `--auto-merge`, fill) with a tick lock and exit codes 0, 3, 14 and 1 for an outside scheduler (SEAM-5).
- `tracks.launch`: start tracks through an argv-only command, with rollback to waiting when the launch fails; `--auto-merge` is refused while it is on (SEAM-5).
- `merge.hooks` (`preGate`, `postGate`, `postPush`): argv-only commands at named merge steps; exit 2 holds the merge with one owner question, and push-check is BLOCKED while a hold is open (SEAM-4).
- `merge_waiting_on`: a task can build and be reviewed, and its merge waits on named owner questions (SEAM-2).
- Per-task `model` and `effort`, with `models.byClass` and `models.effortByClass` defaults (SEAM-1).
- Time-log rows carry `schema_v: 1`, documented in `docs/events.md` (SEAM-3).
- `cloud.send: "auto"` (off by default, a weakened guard): fill can send cloud-suitable K and U tasks to a cloud session, and falls back to local only on a clean refusal (GitHub #8).
- `ravenseat cloud collect <id> --force` collects a pushed cloud branch that has no CLOUD-DONE marker (GitHub #9).

### Changed
- The test suite runs faster: shared git repository templates, guard cases in-process, and the slowest file split in three (TSP-2, TSP-3, TSP-5).

### Fixed
- A usage limit hit by a standalone `claude -p` session on another profile no longer pauses the queue (GitHub #5).
- No more "Waits on your approval" cards for finished agents or when the main session itself is prompting (GitHub #6).
- Cloud routines handle two-message delivery and Conventional Commit prefixes on the CLOUD-DONE marker (GitHub #9).
- A normal red-gate fix loop no longer raises a "Refused or failing tools" card (GitHub #10).
- `ravenseat doctor` warns when `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1` sits in the project settings while Code Mode is off (GitHub #7).

## 0.22.2 (2026-12-08)

**Queue repair: one gate-line run per delivery (K and U tracks run targeted tests, receive runs the quick gate, merge reuses receive's green run), a quick gate that skips the slow end-to-end files and has no 60 % jump to the whole suite, gates that never hang on a nested run or a timed-out merge, Claude's folder found under CLAUDE_CONFIG_DIR (#6), a 15 % memory default with the command that changes each ceiling, and no throttling the owner did not turn on.**

### Added
- **Turns and tools in `ravenseat cost` shows the context each agent type starts with: the first turn's input (input + cache read + cache write) per group, median and max over the agents, with the count and the transcripts skipped without usage; display only (TOK-1).**
- **A LOAD line (and a red gate run's LOAD line) names the top 5 processes by memory now, with name, MB and pid (`tasklist` or `ps`; no list when the call fails); it stops and closes nothing; `loadGuard.topProcesses` (on) (FEEDBACK #67).**
- **push-check prints one `Next:` line: BLOCKED only by a missing full gate names `ravenseat gates --full` (or `--delta`; it pushes nothing), then push-check again, and NOT YET says the owner's word "push" overrides the batch size, the gate proof still applying; `push.nextStep` (on) (FEEDBACK #68).**
- **A red `ravenseat gates --full` run (also in the main checkout) reruns only its failing test files once on the same commit, never the whole suite: green then is flaky-green with the files named (FLAKY lines, push-check's FLAKY line, a finding per file) and accepted by the push proof; red again names every red file and the command for only them; unknown files, a time-out, a dirty tree or more than `gates.flakyRerunMaxFiles` (10) keep the full red with one line why; `gates.flakyRerunFiles` (on) (rf1).**
- **`ravenseat tidy --worktree <path> [--execute]` removes one named merged worktree now by the tidy rules (links as links, never followed) without the age rule, and its merged branch; the orchestrator uses it instead of hand commands (FR-18).**
- **The board has a "Next step" bar under the top bar on every tab but Decisions: the decision that waits on you (with its recommendation and Open in Decisions), else the queue's next task, else with `board.nextStepHints` on (off by default) a hint on Plans and Checks; it only reads and links (GitHub #3).**
- **The checks scan sees Oxlint as a linter and Oxfmt as a formatter (config files, dependencies, commands), so it no longer suggests a linter the project has; Oxfmt places are marked beta (TTM-2).**
- **`ravenseat kickstart gates` says in one line (and `kickstart --json` in `facts.fastProof`) whether the fast push proof (`gates --delta`) works with the gates it proposes or the ones set: ready for a plain `vitest run`, "not yet" for jest, mocha, `node --test` and pytest, and plainly when no runner is known; it writes nothing (DP-3).**
- **A gate command can hold `<flag> {base}` (`npx vitest run --changed {base} --passWithNoTests`): a quick or delta run with a base commit fills in that sha (40 hex only, the same in cmd and sh), and a full run or a run with no base runs it without that part, the whole suite; `gates.targeted` (on by default) (DP-3 rest).**
- **The delta proof accepts a vitest quick gate with `--changed {base}`, and a targeted run that found 0 tests is not proven, saying `--passWithNoTests` exited 0 without running the changed tests (DP-3 rest).**
- **`ravenseat kickstart gates` proposes `npx vitest run --changed {base} --passWithNoTests` as the quick test gate when the `test` script is a plain vitest run (the full gate stays `npm test`), written only with `--apply` and not with `gates.targeted` off; `fastProof` says when the set gates could use it; jest and pytest stay "not yet" (DP-3 rest).**
- **push-check and the push guard can take a green CI run on exactly the tip as the full gate: every workflow in `push.ciProofWorkflows` finished with success (each workflow file and each push or pull_request run on its own, on the push remote's repo), read with one `gh run list` and never waited for, so it fits a commit CI already ran on (a PR branch); pending, skipped, another sha, no `gh` or a red local run on the tip is no proof, with one line saying why; `push.ciProof` and any change to a non-empty workflow list need `--i-understand` (off by default) (DP-5).**
- **A task can name its client (`"client": "codex"`, or the alias `runner`); an unknown one is refused with the known list. The orchestrator only starts its own client's tasks as agents: next, start (also with --force), fill and cloud leave another client's task out and print `WAITING FOR CLIENT` with the command the owner runs it by (`client.waitingLine`, on); batch groups and packs never mix clients, and a pack keeps its client (CX-0a).**
- **A Codex adapter that only prints: `ravenseat pick <id>` on a Codex task prints the exact `codex exec` command for bash or PowerShell (not cmd), read-only sandbox, the worktree as `--cd` and the report as the final message in track-result.md; a fix round gets the Codex mission too; add and edit warn when a Codex task has writing work (class K, D or D+); delivery is the usual deliver and receive with the gates rerun; the flags are to be checked against `codex --help` (CX-0b).**
- **Settings on the board has a "Find a setting" box that searches every tab by title, key, group, explanation and the plain words users type ("money", "timeout", "database", "pull request"), with a synonym table and whole-word or word-start matches (SU-2).**
- **Each settings row shows one short line that says what it does and a "?" for the rest; Weakened, No effect now, Protects against, the "Off:" line of a guard and Reset stay in sight, a row the board cannot set shows its value now, and a list row shows its entries and the command that sets it (SU-2).**
- **The settings search also finds the board's own sections (Theme for "dark mode", Undo last, Tidy, Modules, Add a custom helper, Setup, Rules), and with "Show only what I changed" on a search with no hit says so and offers "Search all settings" (SU-2).**

### Changed
- **The Settings tabs are named by goal: Cost and speed, Checks, Safety, Agents and review, Git and push, Chat and board; every setting is still in one place, and a remembered tab still opens (SU-2).**
- **Plainer setting titles and choice words: no time limit is called a budget, the migration command says it applies migrations (not git push), the memory twins say "this queue" or "project default", and guard choices read "Stop until you decide", "Warn only", "Ask me first"; keys, values and defaults are unchanged (SU-2).**
- **A fix round (`ravenseat resume`) writes its common protocol to `queue-common-<client>.md` in the scratchpad, so a Codex round and a Claude round never share one file; the test now runs resume for real instead of reading its source (cx0 follow-up).**
- **The parallel-wave skill's absolute-paths line also says that new agents inherit a `cd` in the orchestrator session (FR-11).**
- test:changed picks more precisely: the CLI facades pass on only what a command uses, hub modules stop at their direct tests (one line names them), and a FULL --gate pick by hand in a linked worktree is NOT RUN (TSP-7).
- A gate run stopped only by its time budget is unverified, not red: merge runs the gates once and goes on, and the base is not frozen (JAM-1).
- **One gate-line run per delivery: K and U tracks run the precheck and targeted tests and report gates=TARGETED; receive's quick gate is the single run (GQ-2).**
- **ravenseat merge reuses receive's green quick gate run when the branch already holds the base tip (no test step after the merge), and tests only the base's changes when the base moved (MRG-R1).**
- **The quick gate skips the 84 end-to-end test files measured over 30 s (scripts/slow-e2e.json) unless one of them or a file it imports changed, and has no 60 % jump to the whole suite; the full gate and CI still run everything. Targeted vitest runs of up to 10 files no longer wait for the heavy queue. testChanged.adaptLoad is off by default, and testChanged.workers and testChanged.testTimeoutSec set fixed values (TSP-4).**
- **The orchestrator keeps one shell command per call with no `cd`, writes and reads files with Write, Edit and Read, and uses `ravenseat info --json`, `ravenseat merge` and `ravenseat` itself instead of `node -e`, hand merges or `node queue.mjs`, each rule with its why ("Shell shape" in CLAUDE.queue.md, the queue skill and orchestration.md); the FAQ names auto mode and `/fewer-permission-prompts` as the owner's choices (PERM-0).**
- **The memory limit's default `loadGuard.allSlotsFreeMemoryPct` is 15 % (was 40 %, still off on macOS), and a round a ceiling holds back (memory, maxConcurrent, gate slots) prints the command that changes it, with one over-time hint in fill, pulse and the board's status line when it repeats (LG-1).**

### Fixed
- Gate waits can no longer hang the machine: a wait for a gate slot or the evidence lock counts against the run's budget and ends at gateQueue.maxWaitMin as NOT COMPLETED, a nested gate run never waits for its parent, a holder without progress is named STUCK, and a raised slot count reaches runs already waiting (GQ-1).
- The evidence lock token resolves the nearest folder that exists, so a parent gate run that takes it before the store folder is made and its nested run agree (8.3 short temp paths on Windows CI, junctions).
- **The orchestration guide's list of ways to close a review item names `review-item <id> <item> --done "<what>"` for a fix outside git, as the CLI hints already did (fb2).**
- **Setup and doctor recognize a local copy run from its directory marketplace (`<project>/.ravenseat/plugin` installed as `ravenseat@<name>` with `--scope local`): the install is named with its scope, also when installed_plugins.json lists only the cache copy or no entry, instead of "not from an install Claude Code lists" (FEEDBACK #80).**
- **The shell reader lists a command that two of its readings see at the same place once (`cat > a.md <<'EOF'` no longer lists `cat` twice); a real repeat such as `cat a; cat a` stays two entries, and the push guard's order rules still read one entry per reading (gh1 follow-up).**
- **`git push origin <tag>` from the main session asks, saying it is a tag, when the tag's commit is already on the remote base branch, instead of being denied as a branch push; agents, `--tags`/`--follow-tags`, a forced or deleted tag, `<tag>:<tag>` and a tag on an unpushed commit stay denied; `push.tagAsk` (off by default, on needs `--i-understand`) (FR-19).**
- **RT-24 no longer goes red on a busy machine: a step may take 170 s and a scenario 600 s (60 s and 300 s killed a receive that was only slow with every core busy), and its CLI runs no longer block vitest's worker past its 60 s RPC limit; a stuck lock still fails it (FR-20).**
- **A gate run whose tests run Ravenseat on a project of their own no longer makes those nested runs skip that project's evidence lock: the lock a gate run hands its commands now names its own store only, so two nested receives at once stay green instead of reading as TAMPERED or "left no evidence" (GN-1).**
- **`ravenseat cloud send` gives the same hidden-character WARNING line (code points only, on stderr) as cloud-package before it sends a mission with bidi or zero-width characters to the cloud (FR-16).**
- **`npm run test:changed` without a ref that falls back to origin/main now says how many commits HEAD is ahead and how to narrow it (`-- HEAD~1`, `-- HEAD`), instead of silently picking most of the suite (FR-5).**
- **A green CI watch (`push-check --watch-ci`) after a rerun clears the red base the watch itself set for that commit and cancels its waiting CI-<sha7> task, so merge no longer needs `--force-red-base`; a red from the local base gate still needs a local green run (FR-28).**
- **`ravenseat heavy` refuses a command line too long for Windows (cmd.exe 8191) with one line naming the length, the limit and the fix, runs plain `node ...` argv without a shell, and never ends green when the shell rejected the command (FR-27).**
- A test that starts a nested gate run can no longer hang a whole gate: its spawn has its own time limit and a clean environment (shared runNode test helper) (TSP-1).
- **With CLAUDE_CONFIG_DIR set, Ravenseat finds Claude's folder there now (transcripts, review count, STARTED WITHOUT AGENT, user settings), through one helper, lib/clients/claude/folder.js; a test stops new hand-built ~/.claude paths (GitHub #6).**

### Hardened
- **The push guard reads push-check's verdict for the tip with push-check's own functions: BLOCKED (a red base or full gate, the remote ahead, commits outside the queue in threshold mode) or a verdict it cannot read asks the main session with the reason and `ravenseat push-check`, also inside a `&&` chain, and denies any agent that reaches the push; a push to the base of any source but the base by name, a ref moved earlier in the same line, an agent's push without the remote tracking ref, and an agent's push after anything but git reads or `push-check` in its line have no verdict; denied in `dontAsk` and `bypassPermissions`; `push.verdictAsk` (on) (PCV, FR-20, FEEDBACK #81).**
- **The CI proof reads up to 200 runs of the tip (was 50) and gives no proof when exactly 200 come back, since an older red run may be cut off (dp5b).**
- **A pull_request run no longer proves the tip for the CI proof, since gh does not say which branch the PR targets (it may be another one than the base); only a green push run on the tip counts, and a red or pending pull_request run still stops it (dp5b).**
- **In a clean copy the file rerun of a red full run reads HEAD and tracked changes in the copy itself, so a test that writes a tracked file there keeps every first-run file failing; in an archive copy (no git) the rerun is unbound and never turns red into flaky-green (rf1-L1).**
- **A source-scan test keeps tests from handing the parent's GIT_*, HOME or RAVENSEAT_* to a child process (baseline of today's hits, red on a new one); processGuard.test.ts spawns only with a scrubbed env (HE-1, PL-FINDING-2).**

## 0.22.1 (2026-12-05)

**GitHub issue fixes: Claude asks before every GitHub write from the main session, whatever approvals.ask says, and Ravenseat text never asks Claude to post upstream (#4); the canary knows Claude Code 2.1.332 to 2.1.337 (#4); the status line can hide the session cost (#2). Every owner question carries context and a recommendation, and receive sends back a delivery whose questions were never registered. The push guard reads heredocs, here-strings and comments fail-closed, and a docs-only change can reuse a green full run.**

### Added
- **A change that is only root docs (README, CHANGELOG, INSTALL, ARCHITECTURE, CONTRIBUTING) since a green full gate run is accepted by push-check, the push guard, the board and the GitHub texts without a delta run: "full GREEN at A, only docs since (no tests to run)"; a red full run is never reused this way (DP-1).** Setting `gates.deltaProof` (default on).
- **Delta proof before push: when only tests and docs changed since a commit with a green full gate, `ravenseat gates --delta` runs the quick gates (the changed tests) on the tip and push-check and the push guard accept it, saying "full GREEN at A, only tests/docs since (delta GREEN at T, n tests)"; the class comes from git at push time, and config, lock and setup files, `__tests__` helpers and fixtures, deleted tests and added only/skip/todo/fails markers (also in the options form) need `--full`; the delta run must show every changed test as passed; a red full run counts as the base when every test file it recorded as failing (a plain `vitest run` only) changed since; the base must be a `ravenseat gates --full` run (a plain `npm test` records nothing) (DP-1).** Setting `gates.deltaProof` (default on).
- **`ravenseat gates --full` says the median time of the last green full runs before it starts, and a gate command over a minute prints one "still running, N min" line per minute on a terminal (per 5 minutes in a track or when the output goes to an agent) (DP-4).** Setting `gates.progress` (default on).
- **The status line can hide the session cost: `statusline.mjs --no-cost` or `QUEUE_STATUSLINE_COST=0`; the cost is still saved for `ravenseat cost` (GitHub #2).**
- **`review-item <task> <item> --done "<what>"` closes a finding fixed outside git as fixed (ref `outside-git`), with who and what in the item, the changelog and the finding log, instead of a wrong `--reject` (FB-1 #72).**

### Changed
- **Receive stops a delivery whose `ownerQuestions=<n>` has fewer registered questions, with one STOP line and the exact `ravenseat question` command, and sends it back as a fix round; a free-text question card says "No recommendation: the track did not register this question" (OQ-2, `receiveChecks.unregisteredQuestions`).**
- **The always-loaded orchestrator rules say every owner question carries "Recommend: X, because Y" first (or why none), context and if yes / if no, also in chat (OQ-2).**
- **`npm run test:changed` without a ref compares against the newest commit with a trusted green full gate run (an ancestor of HEAD) instead of origin/main, and says which ref and how many commits back; origin/main stays the fallback (DP-2).** No setting: it only narrows the base to a proven commit.
- **Every question the queue builds itself (triage, plan review, CI infra, gate cannot run, fix-round cap, fix plateau) has a category, context, both consequence lines and a recommendation that is one of its choices; a test runs each builder through the strict `ravenseat question` check (OQ-1).**
- **The "focus ended" question says why the queue is paused and how many tasks are ready outside the focus, and recommends continuing when some are, otherwise a new focus (OQ-1).**
- **A question without a recommendation shows "No recommendation: <reason>" on the board and in `decide` (brief and full); a new strict question needs `no_recommendation_reason` when it has no recommendation, as the plan post-check now has (OQ-1).**
- **A new condition, lawyer question or owner task needs `--context` (why, and what waits on it); an update can replace a question's recommendation, context, if_yes or if_no but never clear them (OQ-1).**
- **Setup's first question recommends yes to both and says why, pick's "already done outside the queue?" ask names the commit and a recommendation, and an area reviewer's architecture decision carries context, if-yes and if-no (OQ-1).**
- **The context notice from 250k shows the owner nothing in any session (orchestrator or not, auto or manual); the model only gets a short silent hint to keep answers short and never suggest a new session. Compaction, wind-down and a configured stop keep their messages (FR-14).**
- **`ravenseat wait` ends a timeout with `TIMEOUT, nothing changed` and exit 0 instead of exit 10, so the session no longer wakes as if it failed; the docs say a chat answer does not wake it (FB-1 #69).**
- **The format canary is quiet on `pr-link` rows (seen in real transcripts, one shape, no usage or cost) instead of naming them as INFO (GitHub #4 follow-up).**
- **The commands that close a review item (the done refusal and `review-item <task>`) name `--done "<what>"` next to `--commit <sha>` wherever a fix closes it (FB-1 #72 follow-up).**

### Fixed
- **The gates' "still running, N min" line counts its own ticks**, so a timer that fires a few ms early no longer says "4 min" on the 5-minute line (CI-bfc0945).
- **Gate and inspection tasks own their test path (`tests/guards/` unless one is named) instead of the guard registry, so the test they must write is no ownership drift and gates with different files run in parallel; the registry entry comes from a `WIRE` line run at merge (FB-1 #74, #70).**
- **`plan edit --field category=...` sets `now_category` (a list, also from `security,for-prod`), the missing-category warning names `--field now_category=<security|for-prod|important>`, and add, start and fill no longer warn that a mission names its own mission file (FB-1 #76).**
- **`setup --claude-md` in a project with only AGENTS.md also writes `@AGENTS.md` into the new CLAUDE file, so AGENTS.md keeps loading; doctor shows one INFO row `agents-md` with the fix when a CLAUDE file keeps AGENTS.md from loading (TTM-1).**
- **The control-file, unread-queue and state-file denies of a shell line name the way out: use the Edit or Write tool, or a script file in your scratchpad (FR-6).**
- **Queue agents may run the read-only queue commands `settings` and `settings --json` (no `set`/`reset`), `stats`, `doctor` (no `--fix`) and `setup --dry`; every other queue command stays denied (FR-7).**
- **The control-file guard no longer denies a line that only reads a control file because a file name or pattern holds a write word (`wc -l plugin/CLAUDE.queue.md plugin/docs/install.md`); git, sort and uniq get that pass only with options from a fixed list (FR-8).**
- **The format canary covers Claude Code up to 2.1.337: the session metadata rows of 2.1.332+ (`last-prompt`, `mode`, `atis-latch`, `bridge-session`, `data-flow-records` and ten more seen in real transcripts) are quiet, `pr-link`, `attachment` and `cost-state` are named as INFO without a WARN (the usage and cost in the last two are summaries the queue already counts from each turn and each subagent's transcript); new fixture `2.1.337.jsonl` from shapes only (GitHub #4).**

### Hardened
- **A mission or prompt with a hidden bidi or control character gets one WARNING line naming the task and code point at `add`, `batch pack`, fill and resume; pack and the prompt build are locked to copy the text byte for byte (#77).**
- **`edit` that sets a mission and `cloud-package` (on stderr) give the same hidden-character WARNING line as `add` (#77).**
- **The queue commands an agent may run read-only take only an allow-list of arguments, and an agent's queue command name, flags and `--by` value must be written plainly (no backslash, `$`, quote or backtick), so `--for\ce` or `--by ow\ner` no longer slips past (fr678 review).**
- **A queue agent's queue call with a bracket, `$`, a backtick, a brace or PowerShell's `--%` outside single quotes is denied: the shell evaluates those, so the guard cannot read the call word for word (fr678 review).**
- **The control-file guard's plain reads leave out `test` and `printf` (`-v` runs an array subscript in bash) and take an allow-list of git, rg, sort and uniq options, so `git grep --open=`, `rg --hostname-bin=`, `sort --out=` and `uniq - <file>` keep the write check (fr678 review).**
- **The doctor `canary` row, the crashed-check row and the Checks card no longer say "report ... at <url>": they tell the owner to open the issues page themselves with a ready line to paste (version and row types, no content), and say Claude does not post it; a test locks it (GitHub #4).**
- **CLAUDE.queue.md has one rule for every session: no issue, comment, PR, gist or release on any GitHub repo unless the owner asked for that post in this session, and a doctor row or hint is not the owner; the track mission says "post on GitHub" beside never push (GitHub #4).**
- **The push guard reads a line without its `#` and `<# … #>` comments and without its heredoc and here-string bodies too, so an apostrophe there no longer hides a queue call or a push on a later line, in Bash and PowerShell; a heredoc it cannot pair with its closing line leaves the rest of the line unread (fail closed), and each line of a queue agent's command that starts with the queue CLI must be read as that whole call at the top level, or it is denied (gh1, security review).**
- **The main session's `gh` commands that are not reads (create, comment, merge, review, delete, `secret set`, `workflow run`, `auth token`, a `gh api` call that is not a plain GET, gh run through a variable, Start-Process or xargs, a gh line the guard could not read) get Claude Code's permission dialog, "only if the owner asked for this post"; reads, `gh status`, `gh browse`, local downloads and clones, `which gh` and commit messages that name gh stay free, and Ravenseat's own `--post` asks once (gh1, GitHub #4).** It always asks, also with `approvals.ask` off; in `dontAsk` and `bypassPermissions` it is denied.
- **A queue agent's call of any orchestrator script (`node …/gates.mjs`, `./prepare-track.mjs`) must be written word for word like a `ravenseat` call: a bracket, `$` or backtick in it is denied (gh1).**

## 0.22.0 (2026-12-05)

**Agents ask you less and stall less: a queue agent sees the tools the project has, and gets a clear no with a pointer when it reaches for a package that is not there; the push guard reads heredocs, pipes and subfolders better and asks the main session less often for nothing. Settings are easier to read (Show only what I changed, a Basic set for a new user, one confirm dialog for every weakening). Git for Windows' own default no longer stops push-check after a Git update, long chats are no longer told to start a new session, the light review stays on until real tests ran green, and an optional `.ravenseat/` folder keeps everything Ravenseat adds in one place.**

### Added
- **`ravenseat setup --root .ravenseat` keeps the config, rules, docs and data in one `.ravenseat/` folder (IN-5, opt-in): one lookup decides for every command, hook and reader, the root file wins when both exist, and doctor WARNs then; the guide has a table of what may be git-ignored.** No setting: the layout is where the config file lies.
- **A fake secret in a test no longer stops the merge at receive: a value that starts with `fake-` in a test path is named (`SECRET (test fake, allowed)`), counted and logged as `secret-test-fake`, for the built-in scan and gitleaks (IN-11).** Setting `secretScan.testPrefix` (default `fake-`, `""` = off).
- **`ravenseat stats comms [--days n] [--transcript <path>] [--json]` shows per day how the orchestrator writes to you: closing length, early recommendations, non-technical share, re-asks, idle closings and the "as recommended" share; counts only, no text (EM-1).** No setting: read-only, 0 tokens unless run. Reads the transcript as a stream, so a main session of hundreds of MB works.
- **The orchestrator writes to you answer first and short, with a calm coworker's voice used sparingly: writing-style lines in `CLAUDE.queue.md`'s Orchestrator rules, switched in your copy at once (EM-2).** Setting `communication.mode` (default `coworker`, `engineer` all technical, `default` none and 0 tokens).
- **The repo lints itself: `npm run lint` (ESLint 9, only rules that catch bugs, no style rules) runs as a CI job and first in this repo's quick and full gates (LINT-1).** Contributors only; nothing changes in projects that use Ravenseat.
- **Gate rows record `tree`, `setup_hash` and `toolchain`, and `ravenseat gates --health` shows how many runs an earlier green run on the same tree would have spared (GF-6 step 1, measurement only).** No setting: it skips nothing and costs 0 tokens.
- **Every mission has a short "Tools here" block under the gate line: package.json scripts (without the whole-suite `test` and `gates` scripts) and devDependencies, the `node_modules/.bin` names, the gates, `npx vitest run <files>` when vitest is installed (behind `ravenseat heavy --` when the heavy guard is on), `node --check` and read-only git, each list capped (tc1).** Setting `mission.toolCatalog` (default on, about 150 tokens).
- **`guards.agentPackages` lists npm packages a queue agent may run with `npx` although the project does not have them; only npm name characters count, and doctor names a bad entry (tc1).** Setting `guards.agentPackages` (default `[]`; a non-empty list is a weakened guard).
- **The push guard's known-package lookup (package.json and `node_modules/.bin`) lives in `lib/pushGuard.js` and is tested: an installed tool never asks or denies (tc1).** No setting: the behavior was already there.
- **The guard log's `npx-unknown` row names the npm package (a checked name, never the command), and doctor suggests an install for a package agents asked for 3 or more times in 7 days, e.g. `npm i -D eslint`; nothing is installed (tc1).** Setting `learning.packageSuggestAt` (default `3`, `0` = off).


### Changed
- **The board's Settings are easier to read (SU-1): Show only what I changed (N) with Reset to default, Basic is what a new user needs, misplaced rows sit in their category, the gate time limits say "time limit" and print the command to raise them, choices show plain words, and every weakening opens one red dialog where OK unlocks only after the slide.** No setting: keys, defaults, stored values and the server's 422 check are unchanged.
- **`node scripts/test-changed.mjs --gate` run by hand in a track's worktree prints one line first when its pick is the whole suite: that it will run everything, about how long the last full run took, and that `ravenseat receive` runs the quick gate itself (GT-1).** No setting: it stops nothing and costs 0 tokens.
- **`node scripts/test-changed.mjs --gate` run by hand without `QUEUE_GATE_BASE` uses the fork point `gates.mjs` would use in a linked worktree with own commits, and says which; the main checkout, no own commits or an unclear git stay FULL with the reason (GT-1).**
- **A track's own quick gate no longer runs a whole-suite pick it cannot finish in its budget: `test-changed.mjs --gate` runs no tests there and the gate shows `NOT RUN` (exit 4, never green or red); receive, merge, the main checkout, `--evidence` and `npm run test:changed` still run it in full (GT-1).** No setting: it only replaces a sure time-out.
- **The context notice and stop in a session that is not the orchestrator point to compaction, and the model is told not to suggest a new session or a handover note: the project state lives outside the chat, so compaction is safe.**
- **A queue agent's `npx` of a package the project does not have is now denied instead of asked, with a pointer to the mission's tool list and `guards.agentPackages` (tc1).** Setting `guards.agentNetwork` (default `deny`; `ask` keeps the question, `off` none); the main session is unchanged.

### Fixed
- **A queue agent whose shell sits in a subfolder no longer gets `npx-unknown` for a package in the root `package.json` (`ravenseat heavy -- npx vitest run …` from `plugin/scripts`): the lookup reads every `package.json` and `node_modules/.bin` from the folder up to the git root, as npx does, so a stub `package.json` no longer hides the root's tools; outside a git repo only the folder itself counts (tc1).**
- **`cd <path> && npx <tool>` is judged by the package.json and `node_modules/.bin` of that path, where npx runs, when the path is in the same repository (another worktree counts) and not git-ignored; any other cd, or a cd with a variable, `~`, a glob, a relative path or a second cd, keeps the session's folder (tc1).**
- **A track gate command stopped at the time budget now says `TIMEOUT` (its line, the flaky verdict and the closing line) instead of a red "failed" or "red again", and gets no flaky rerun, since a second full budget usually stops again; the run stays not green (GT-1).**
- **A git-ignored or never-committed `CLAUDE.queue.md` is named by its main-tree path first in the mission (IN-5).**
- **`pin-local --yes` excludes only the copy, its marketplace and record, so a tracked `.ravenseat/guards.json` stays in git; an old `/.ravenseat/` line is named, never rewritten (IN-5).**
- **`catalog check`, `show` and `find`, failure classes and rules read the main tree from a worktree, so an ignored `docs/queue/` no longer gives "No catalog" or core classes only (IN-5).**
- **An unset `timeLog` follows `dataFolder`, so a moved data folder no longer recreates `scripts/.queue/`; doctor WARNs on one left at the old default (IN-5).**
- **Doctor also WARNs when an unset `timeLog` now follows a moved `dataFolder` while the old `scripts/.queue/times.jsonl` still exists, with the fix (IN-5 review).**
- **The control-file fingerprint hashes the queue rules file where the layout puts it, so an edit to `.ravenseat/CLAUDE.queue.md` is named at receive (IN-5 review).**
- **Setup and doctor count only the import line for the layout in use, so `@CLAUDE.queue.md` in a `.ravenseat/` project no longer passes as importing the rules (IN-5 review).**
- **`setup --root .ravenseat --dry` on a new project names the `.ravenseat/` import line, as the real run writes (IN-5 review).**
- **The mission header, `catalog show`/`check` and doctor's catalog row name the docs folder of the layout in use instead of a fixed `docs/queue/` (IN-5 review).**
- **Git for Windows' own `diff.astextplain.textconv = astextplain` in the system config no longer stops push-check, receive or merge after a Git update: one INFO line and a time-log row, and it is taken into the baseline as `known-default` (doctor only compares); `core.editor` and hooks still stop (FR-13).** No setting: `gitSurface` warn/off stay the way to soften more.
- **`queue.mjs push-check` (or another command only `ravenseat` runs) now says `"push-check" is a ravenseat command: run ravenseat push-check.` instead of suggesting the same word back; a suggestion is never the typed word (FR-12).**

### Hardened
- **A queue agent's `npx`, `bunx`, `pnpx` or npm/pnpm/yarn `exec`/`x`/`dlx` is denied under `guards.agentNetwork` deny (asked under ask) when it sets another registry or config: `--registry`, `--userconfig`, `--globalconfig` or a prefix of them of 3 letters or more (also before the subcommand), `--@scope:registry`, pnpm `--config.*registry*`, or an `npm_config_*`, `YARN_*REGISTRY*` or `BUN_CONFIG_REGISTRY` variable, since it fetches even a known name from a source the agent picks; an option value before the subcommand (`npm --prefix X exec pkg`) no longer hides the package from the check (tc1). Known limit: an `.npmrc`, `.yarnrc.yml` or `bunfig.toml` is not read.**
- **The push guard now asks the main session, and denies agents, when a push or override hides in a heredoc, here-string or pipe into node or python, a script file written and run on one line, a shell reading `/dev/stdin`, `|& sh`, `> >(sh)`, a nested `$( )`, .NET `Process::Start`, a typographic quote, a `%VAR%` word, a push alias or a run-time merge argument (PG3).**
- **The light review (`reviewer-light`) stays on until the delivery's quick gate has run real tests green: an empty workflow file, a lint-only or `true` gate, gates.full alone, 0 tests or an unrecognised runner no longer turn it off, and receive says in one line why it was added or skipped; the gate record carries `tests_seen` (LR-1).** No setting: a computed state; `ravenseat helpers off reviewer-light` still turns it off.
- **The light review also stays on when the delivery changed what the quick gate runs: package.json `scripts` (any key, formatting aside) or a file a quick gate command names; an unreadable package.json at either end counts as changed (lr2).** No setting: it only keeps a review on and never stops work.
- **The push guard asks the main session less often for nothing on lines it reads in full (git near the push word, an override in the queue command's segment) and for PowerShell `$var` statements; any other line asks as before, and agents are unchanged (pg2).**
- **A real provider key behind the test prefix (`fake-` and a cloud access key, a GitHub or chat bot token), a JWT without the prefix in its payload or with a real one glued on, a real key on the same line as a fake (also after `&`, `=` or `:`), or an unsafe or provider-looking prefix (`e`, `fake`, `ghp_`), still stops the merge (IN-11).**
- **The generic and URI rules judge every match on a line, not only the first, so a real password after a rejected word or reference is caught, next to a test fake too (IN-11).**
- **A line over 4000 characters is never a test fake and is judged at once, no longer slowly on a long JWT-like run (IN-11).**
- **A line with many rejected `name = value` pairs is judged at once and counted as a hit, and the built-in scan checks its time limit per line, so a run of such lines ends as an incomplete scan instead of past the push guard's limit (IN-11).**
- **A key name that starts with the test prefix (`"fake-api-key":`, `fake-x_api_key=`) is no longer blanked with the fake values, so a real value after it still stops the merge (IN-11).**

## 0.21.0 (2026-12-04)

**You can step away and come back: `since` and `decide` turn what waits on you into one numbered list you answer in a line, the queue can be drained, a dead agent's work is saved, and a merged task can be undone. A Timeline and `schedule` show what ran and what comes next. Installing is easier to get right (`pin-local`, setup prechecks, a plugin section in doctor), and the guards refuse a call when they crash or time out instead of letting it through.**

### Added
- **`pulse-check --until <HH:MM|ISO> [--max-ticks <n>]` gives an away loop an end: past the time or the tick count it prints only `LOOP END: <why>. Stop the recurring check.` (FL-5).** No setting: a flag; ticks in `away-loop.json`.
- **The context hook tells the orchestrator "The owner is back: stop the away loop now" when the owner writes while a loop runs, and records the loop as ended; the loop's own prompt does not count (FL-5).** No setting: advice only, a line only while a loop runs.
- **With `awayLoop.offer` on, a leaving phrase gives one question about an away loop with `pulse-check --until <now + awayLoop.maxHours>` (FL-5).** Settings `awayLoop.offer` (off: a loop costs tokens) and `awayLoop.maxHours` (10).
- **`ravenseat since` groups what waits on you (Decide before build, You must do yourself, Before release, Small findings to batch, Operations), numbered once with the [id] so "1, 3 as recommended" maps to ids (FL-3).** Setting `report.groupQuestions` (on; off is the one count line).
- **`decide --ids 1,3` right after `since` maps the numbers through the list since printed, not decide's; a number that is no open decision (the batch queue, a held push) is refused by name and nothing is applied (FL-3).** No setting: rides on `report.groupQuestions`.
- **The Nth time the push or write guard asks the same question in one session (guard, rule, command shape), the ask gets one line: what repeated, how often, and the smallest fix (the guard's own setting, or "queue a fix"; never an allow rule, which does not stop a hook's question); once per pattern, the guard still asks (FL-9).** Setting `guards.askRepeatHint` (3, 0 = off).
- **`plan new --asked-in-chat` records on the entry that the owner questions were asked in the chat and quiets "owner without a linked owner question" (IN-12).** No setting: a flag.
- **`ravenseat doctor` WARNs on a top-level key written twice in queue.config.json, with the key, both lines and `settings set` to change one value in place (IN-12).** No setting: a warning.
- **`pulse-check` and the takeover say `GONE <id>` when a running attempt's agent is gone: quiet for `limits.silentMin` and its session ended or another session took over the queue, one line with `resume <id> --reason context` (IN-16).** No setting: read only, 0 tokens; `limits.silentMin 0` turns it off with SILENT.
- **`resume <id> --reason context` of an attempt whose agent is gone ends it instead of refusing, after saving the agent's uncommitted work in its worktree as one WIP commit on the branch (pathspec, never ignored files), with the file count; a live attempt is still refused (IN-16).** Setting `resume.saveUncommitted` (on).
- **`receive` tells a missing report from an unfinished track: commits without `track-result.md` (and no PARTIAL) give `REPORT MISSING` with "ask the agent for its report, or write it from the commits", not resume; both cases name the worktree's uncommitted files (IN-16).** No setting: lines only.
- **When no worktree has `queue/<id>` checked out, `receive` and `merge` run the gates and the done command in a worktree whose HEAD is detached at exactly the branch's tip, and say so in one line; detached at any other commit is still refused (IN-16).** No setting.
- **The LOAD line and the load guard say whose load it is: the queue's running tracks times about 0.7 GB per track (an estimate) against the memory in use, "most is outside the queue" or "most is the queue's", with no process listing.** Setting `loadGuard.labelOutside` (on).
- **Under that line, a hint that fits the cause: "Close other programs or wait." when the load is mostly outside the queue, "Wait for a track to finish." when it is mostly the queue's.** Rides on `loadGuard.labelOutside`.
- **`review-item <task> --map "<item>=<task|batch|fixed:sha>,..."` places many findings in one call, all or nothing: one unknown item or task changes nothing (IN-10c).** No setting.
- **`review-item <task> --round <n> --commit <sha>` closes every open item of that review round the commit fixed, one line each, and names the ones it could not close (IN-10c).** No setting: same checks as `--commit`.
- **Compaction is silent in compact mode auto: the orchestrator's context notice shows the owner nothing, and the notice, the compact text and the after-compact text tell the model to say nothing about context size, the handover or a new session.** No setting: follows `ravenseat compact auto|manual`.
- **docs/queue.md "Plain phrases": "I'm leaving" (save the handover's Now, answer "all saved"), "back" (`ravenseat since` in at most 8 lines), "cut to n tracks" / "back to normal" (`limit maxConcurrent`), "stop new tasks" (`pause --drain`); one pointer line in CLAUDE.queue.md.** No setting: guidance.
- **After a merge and in `orchestrator pulse` (push mode owner): one line `N commits held on <base>, not pushed (say "push" when ready)`, once per new base tip, never a question.** Setting `push.heldLine` (on).
- **`decide --apply-recommended --ids` takes the owner's words on the list `decide` printed last (`1-5,7`, `all`, `all except 4`, `explain 2`) and refuses numbers, naming the ids, when the list changed since.** No setting: runs only on the owner's answer.
- **Reminder ladder: an owner question is shown in full once, later rounds give `N waiting on you: <ids>, I recommend "<answer>"` (when every open question has a recommendation).** Setting `ownerQuestions.reminder` (ladder).
- **Review signal `loosening`: a delivery that makes a gate, check or guard less strict (a removed guard line, a changed comparison or limit, an added allow-list entry, a new early return or skip) lifts `reviewer-security` in, with `file:line` and the rule per hit in the receive line and the package.** Setting `review.signals.loosening.enabled` (on; one review only when it fires).
- **`ravenseat pause --drain [--reason "…"]` stops new starts for the whole queue (fill, next, start: exit 15, `start --force` passes) while running tracks finish; bare `ravenseat resume` lifts it, and pulse-check says `DRAINED: nothing running` once.** No setting: a command, off until the owner asks.
- **While drained, `show`, `pulse-check`, the after-compact text and the board's "Next up" carry one line: "Queue drained since <time> (<reason>); `ravenseat resume` to start new tracks."** Display only, no setting.
- **docs/queue.md maps the owner phrases "stop new tasks" and "let them finish" to `pause --drain` (CLAUDE.queue.md had no room under its char budget).** No setting.
- **`ravenseat decide --apply-recommended --ids <ids> [--except <ids>] [--partial]` records the recommended answer of each id by running the same per-item command `decide` prints (`--by owner`), one line per id; an id with no recommendation is refused by name, and the rest is applied only with `--partial`.** No setting: runs only on the owner's bulk answer.
- **Setting `ownerQuestions.mode`: `remind` (default, questions are collected and never asked in a blocking dialog while anything can run) or `dialog` (ask at once); the text after compaction names the active mode.** Setting `ownerQuestions.mode` (remind).
- **`ravenseat setup --record` writes only the setup record (`<dataFolder>/setup.json`), and `/ravenseat:setup` runs it as its last step, so a setup done in the chat counts.** No setting: setup flag.
- **`ravenseat orchestrator pulse` and `ravenseat receive` end with one line `N waiting on you: <ids>` while owner questions are open (oldest first, at most 10 ids), for the orchestrator to repeat in the chat.** Info line only, no setting.
- **At receive, a GATE line whose file a test in the same delivery tests becomes a recommendation (no gate task, with the command to propose it anyway), and a gate proposal says when its file is in a git-ignored folder, so the gate would not travel with the code.** Setting `gates.testCovers` (on).
- **The install lines in the README, the guide and INSTALL.md use project scope, the recommended default, and the guide has "Which scope?" (who gets it, which file, committed or not; moving from a global install; turning the global copy off in one project). `ravenseat setup` names the scope it runs from, and from user scope says in one INFO line that project scope is recommended.** No setting: setup output, stops nothing.
- **The update banner, `ravenseat show` and `ravenseat doctor` build the update command from where the plugin was read: a pin-local copy gets `pin-local --refresh` from the newer copy, a project or local install `--scope project|local`; a user install keeps the plain command.** No setting: it follows the install.
- **`ravenseat pin-local [--dir .ravenseat] [--refresh] [--yes]` keeps a pinned copy of the running plugin in the project without Ravenseat's tests and fixtures, writes a marketplace named `ravenseat-<folder>`, and prints the local-scope commands and the line that turns a global copy off; `.git/info/exclude` only with `--yes`.** No setting: manual.
- **`ravenseat doctor` warns when a user-scope install and a project- or local-scope install are both on for this folder, with both and the exact uninstall or `enabledPlugins` off line.** Rides on `doctor.installCheck` `true`.
- **`ravenseat plan areas` lists the areas the config no longer has, and `--prune` deletes those no project points at (one the focus names is kept, with the reason).** No setting: manual flag.
- **`ravenseat project <pid> --rename <new>` moves a project id everywhere (tasks, focus steps, plan entries) and refuses a taken id; `project <pid> --delete` removes one with no tasks, or only cancelled ones, and otherwise refuses with the count.** No setting: manual, undo takes it back.
- **`ravenseat setup` (also `--dry`) first names a missing git repo, first commit or git identity in one PRECHECK line that asks once; it never runs git init, git config or a commit itself.** No setting: setup output.
- **`ravenseat setup --data-folder <dir>` writes the data folder into a new queue.config.json and uses it for .gitignore and setup-base in the same run; a config copied from the example gets project values for the name, gates and areas still on the example's, and the note names them.** No setting: setup flag.
- **`ravenseat setup --settings local` writes the recommended settings to `.claude/settings.local.json` (keys the shared file sets are left out), and `--claude-md local` the import line to `CLAUDE.local.md`; the plain flags work as before.** No setting: setup flags.
- **`ravenseat doctor` has a `plugin` section: the running copy and its path, every Ravenseat install with scope, version and folder marked active here, other project or turned off here, and a WARN for an older copy than its marketplace clone or two installs on at once, with the `enabledPlugins` line to turn one off.** Read only, offline. `doctor.installCheck` `true`.
- **Reviewer FINDING lines can end with `| catchable_by: gate|probe|test|instruction|no`, stored on the finding log row like an imported review's value; a missing one on H/M is a warning only.** `review.catchableBy` `false` (off: prompts unchanged).
- **An H/M finding marked catchable by a gate, probe or test proposes the gate task for its class and area, and one marked instruction proposes a mission line, under the shared cap and the remembered declines; false-positive and duplicate never count.** Rides on `learning.proposals` `false`.
- **`ravenseat xreview list --sources` shows per review source the unique H/M findings, the overlap with other sources and the false positives, beside the time and cost you enter with `xreview cost <source> --minutes N [--usd X]`; source names reach no agent.** No setting: manual.
- **`ravenseat xreview pack <id>` writes a neutral change package for a review you run by hand: bound to the tip sha, private paths left out, secrets masked, diff capped, the locked criteria and the fixed answer format.** No setting: manual.
- **`ravenseat xreview import <id> --source <name> <file>` brings that answer back as finding log rows (stage review, the package's sha); one half row refuses the whole file.** No setting: manual.
- **`ravenseat xreview list` shows packages, imports and H/M/L per task, and `xreview judge <F-id>` records your verdict on each finding.** No setting: manual.
- **The task panel on the board shows a task's reviews run by hand: packages, imports with source and H/M/L, the verdict per finding and the judge command to copy.** Read-only, no setting.
- **`ravenseat xreview list <id> --fix-file <file>` gives a fix round the imported findings as plain file:line lines with no source.** No setting: manual.
- **The orchestrator wind-down at 350k (start, fill and next refuse with exit 6) has a setting, and 0 switches it off; `CONTEXT_WIND_DOWN` still wins.** `contextGuard.windDownK` `350`.
- **The orchestrator message stop at 550k has a setting, and 0 switches it off; `CONTEXT_STOP_ORCHESTRATOR` still wins.** `contextGuard.stopOrchestratorK` `550`.
- **The PARTIAL message to tracks (2nd compaction or 280k) has a setting, and 0 switches it off; `TRACK_CONTEXT_WARNING` still wins.** `trackContext.partialK` `280`.
- **The track end gate (one extra turn for a track that stops with nothing delivered) can be switched off.** `trackEnd.gate` `true`.
- **The read guard can be switched off as a whole (auto-loaded files, large and long files, the read hint); private paths closed to reading stay closed.** `readGuard.enabled` `true`.
- **The state file write guard can be switched off; queue.config.json stays closed to queue agents either way.** `guards.stateFiles` `true`, off is a weakened guard.
- **The main session's forced push, --all/--mirror, --tags and base delete can ask or be judged as a plain push instead of a deny; agents stay denied.** `push.irreversible` `deny`.
- **A push in the main session the guard cannot read (unknown target, send-pack, run-time subcommand, encoded PowerShell) can run without the question.** `push.unreadAsk` `ask`.
- **The push question about a missing or red full gate can be turned off on its own.** `push.fullGateAsk` `true`.
- **A push that carries a data folder or private file can warn instead of stop.** `share.trackingGuard` `stop`.
- **The queue agent rules of the push guard (no push, no aliases, allowed queue commands, no migration run, no gate evidence touch) can be turned off; config writers and owner overrides stay denied.** `agentGuard.queueRules` `true`.
- **The network guard for agents can ask instead of deny, or be off; the npx question goes with it.** `guards.agentNetwork` `deny`.
- **Doctor names active gate guards with no red fixture that shows they fire, and `ravenseat guards fixture <G-n> <path>` records one; doctor only checks the file exists.** `learning.fixtureCheck` `true`.
- **The test weakening warning names an added JS or TS test that returns before its first assertion or only logs, never a stop.** `testWeakening.silentSkip` `true`.
- **Every finding log row names the stage of the pipeline that caught it (`stage`: track-gate, merge-gate, ci, review, fix-round and so on), or null where the source cannot tell.** Passive, no setting.
- **`ravenseat finding stages [--apply]` fills the stage on older finding log rows where the source or the time log makes it certain: a dry run count first, follow-up rows on apply, idempotent.**
- **`ravenseat finding stats [--days N] [--json]` shows where findings are caught per stage and source, which classes only review caught (gate candidates), what slipped past green track gates and which gate commands never go red, with their time; the Statistics tab has the top lines.** Read only, no setting.
- **`ravenseat finding log` records findings from a review run outside Ravenseat (`review:external:<name>`, one row or `--from <file.jsonl>`); a half row refuses the call, and repeats count these rows like any other.**
- **A D or D+ task with no acceptance and no done_when gets one line at add and start, quiet with `--no-criteria-reason "<why>"`.** `planChecks.criteriaClasses` `["D", "D+"]`.
- **A task over 180 content minutes gets one line at add and start suggesting a split, never a stop.** `planChecks.maxTaskMin` `180`.
- **Receive holds the track's claims against the time log: `gates=OK`, `probe=red→green` and added tests with no logged run behind them are one WARN line each in the output and the review package, never a stop.** `receiveChecks.claims` `true`.
- **Receive holds a fix round to hard limits: gates green, only the task's owned files, no protected path and at most 200 changed lines; each breach is one WARN line, never a stop.** `receiveChecks.fixRoundLimits` `true`, `fixRoundMaxLines` `200`.
- **Every compaction in every session gets one short fixed focus (the user's own words, running work, verified on which sha, unpushed work); a typed `/compact <focus>` replaces it.** `compact.focus` `true`; the pasted line is plain `/compact`.
- **A track that hits the same failure three times with edits between gets one neutral line saying what failed and how often, once per failure, never a stop.** `loopHint.enabled` on, `loopHint.repeats` `3`.
- **`ravenseat handover write --from <file> [--append]` writes the handover note in a store transaction; the queue and parallel-wave skills use it.**
- **Doctor, the pulse check and the Checks tab name processes Ravenseat started that outlived their starter or their time budget, with the stop command, and tracks far over their estimate.** `processGuard.sweep` on, `processGuard.autoKill` `false`, `tracks.overtimeFactor` `2`.
- **`ravenseat secrets scan [--history]` finds keys already in tracked files or old commits, names file, line, rule and a hash, never the value, and changes nothing.** `secretScan.historyDepth` `200`, `secretScan.rescanDays` `14`.
- **Doctor says when Claude Code's Code Mode is on, and `ravenseat cost` counts REPL calls and the tools inside them on one line.** `codeMode.policy` `warn`; read only, never sets the flag.
- **An empty board offers a made-up demo board, locked down in its own folder.** `board.demoOffer` `true`.
- **A Timeline tab on the board shows what ran, what runs and the rough plan ahead, as a chart or a table.** Read only;
  `board.timeline` (on in full, off in lite), `board.timelineHorizonDays` `3`, `board.timelineRows` `step`.
- **Drag a bar or a step row on the Timeline to change the order, with a preview of what it does to the plan and Undo.**
  `board.timelineDrag` `true`, `board.timelineDragPreview` `true`.
- **Track reports state a one-way or two-way door and a one-word blast radius, the reviewer checks them, and Decisions,
  `ravenseat decide` and the PR body show them, a one-way door first with a badge.** Display only, never a guard.
- **`ravenseat board open --task <id>` opens the board on that card, your own edits count in Changed 24 h and History,
  and Statistics shows how often the gates ran twice after a merge and the gate queue wait.**
- **`ravenseat schedule` plays the queue forward and shows when each focus step is expected done, plus the next tasks
  with a rough start and length.**
- **Receive spots a new package, a migration, deleted files and unstated choices, marks what was not asked, and
  Decisions shows them with auto-approved proposals under Decided for you, each with how to undo it.** `decisionSignals.enabled` on.
- **`ravenseat undo <id>` takes a merged task back out with one new revert commit, after showing what else touches the
  same files and a y/N.**
- **Since you left: what merged, recovered, got stuck, waits on you and cost while you were away, in Decisions and
  `ravenseat since`.** `board.sinceLast` on, `board.sinceLastWindow` `last-seen` (or `24h`, `7d`).
- **`ravenseat catalog deps --audit` checks your lockfiles against OSV.dev, only when you run it.** `deps.audit` `manual`.
- **The board counts what waits on you in the tab title, links to a view and card in the address, has keyboard
  shortcuts with a `?` overview and quick filter buttons, and the time log marks when the queue starts and goes idle.**
  `board.titleCount` on, `board.shortcuts` on, `board.quickFilters` on in full, off in lite.
- **Each card has a History in the detail panel and `ravenseat info <id> --history`, `Ctrl+K` opens a palette that goes to
  a view, card or setting, and the search takes fields like `class:D status:blocked age>2d` with suggestions.**
  `board.palette` `true`, `board.structuredSearch` `true`.
- **Sensitive zones show at add and on the card, `catalog zones` proposes some, built plans are compared with their
  estimate, and a big plan can get a devil's advocate.** `zones.detect` on, `plans.postCheck` on, `plans.devilsAdvocate` off.
- **The README shows four incognito AI reviews of Ravenseat, for fun.**
- **A large plan can be queued in stages: the first part now, the rest waiting on one checkpoint question that opens
  when the first part is done; a large unplanned batch at `add` gets one warning line.** `plans.checkpoint` `offer`, `add.largeBatchWarn` `5`.
- **A large request is offered shaping first, a large plan gets a one-page decision section, and setting it to ready
  without one warns.** `shape.nudge` `offer`, `plans.decisionNote` on, `plans.readyCheck` `advisory`.
- **`add` and `start` warn about paths the mission names outside the task's files, a K/D/D+ task with no files and a
  D/D+ task with no size, and `receive` notes an owner question count that does not match the report.** `planChecks.*`, on.
- **The catalog can mark sensitive zones (kind `zone`: paths, applies or keywords, and a reason).** None ship; an
  accepted zone only raises attention.
- **A task with acceptance criteria always gets the gap reviewer.** `helpers.reviewer-gap.acceptance`, on.
- **A short plan review runs on the triage step before a class D+ task or a zone task starts.** `planReview.mode`,
  `advisory`; the blocking mode is a setting.
- **A task can name its riskiest assumption, and the track tests it first and stops with PARTIAL if it fails.**
  `--risk-first`; `mission.riskFirst`, on.
- **Catalog entries can reach tasks by class, domain, project, feature or label, not only by files.** `applies` on the
  entry, `catalog propose --applies class:D,label:visual`; no new setting.
- **The catalog excerpt names the installed version of each library a task imports, from the lockfile, with its local
  types and docs.** `catalog.depsExcerpt`, on.
- **The full gate before merge can run in a clean copy of the exact commit.** `gates.runner` (default `worktree`); try
  it once with `ravenseat gates --full --clean`.
- **`ravenseat issues list` and `issues import` propose GitHub issues as plans or tasks, and a linked task shows
  "Issue #12" and gets `Refs: #12` at merge.** Read only, on command only, `--with-body` keeps the body as framed data;
  `issues.refsTrailer` on, `issues.labelMap` off.
- **`ravenseat issues report` and `ravenseat pr` comment on or close linked issues and open one draft PR per batch
  after a push, each a preview first and your yes.** A secret blocks the post; `issues.onPush` off, `push.pr` off.
- **`ravenseat release-notes` drafts notes since a tag, grouped Added, Changed, Fixed and Hardened.** Local by default;
  `--github --post` creates a draft release after your yes and never publishes it.
- **`ravenseat tidy` lists merged worktrees and branches left behind anywhere on disk and removes them on request.**
  Doctor shows the count (`tidy.doctor`, on); removing after a merge is off (`tidy.afterMerge`, off).
- **Statistics measures the cost of each cache expiry, keeps a quota history and can sample the machine while the board
  runs.** The machine sample is off by default (`metrics.machineSampleMin`, `0`).
- **A gate that cannot run, SPINNING tracks and an owner mark on missions.** `receive` asks instead of a fix round,
  stored track text is redacted or withheld, and `SPINNING` and `SUSPICIOUS CONTENT` lines only warn.
- **Plans: "+ New plan" (key `n`) and `ravenseat plan capture` put an idea in the Inbox with only a title.** On by
  default (`features.plans.inbox`, on).
- **Plans: a plan page offers Turn into tasks or See tasks, and the Queue search takes `plan:<id>`.**
- **Plans: the search also finds plans by the words in their plan document and shows the matching sentence.** On by
  default (`plans.searchDocuments`, on).
- **Plans: `/plans inbox` has Claude propose how to sort each Inbox item, and you Accept, Edit, Decline or Merge it
  (keys 1 to 4).** Nothing applies by itself (`plans.inboxTriage`, `on-request`; `plans.inboxAutoApply`, off).
- **`ravenseat cost` shows each cost measure's expected effect beside the measured one.** With too few runs it says
  `not enough runs yet`.
- **A SILENT track gets a local evidence snapshot, redacted before writing, and the SILENT line says where.** On by
  default (`silentSnapshot.enabled`, on).
- **`ravenseat catalog propose` writes the next free design choice as proposed, accepting one that supersedes another
  marks the old one superseded, and an owner answer can become a proposed choice.** Through `resolve --keep` or the
  board's **Keep as design choice** (`catalog.captureAnswers`, `explicit`).
- **"Not building": a declined proposal or a set-aside Checks card can be kept in the catalog, and new proposals that
  match one get an INFO line.** Advice only (`notBuilding.match`, on).
- **Catalog entries have a `kind` (decision, design, stack, dependency, not-building) and `except` paths, and
  Decisions lists them by kind as Project catalog.** Design entries reach missions and reviewer-design, and accepted
  stack entries reach the Checks tab and the dependency notes (`catalog.stackFacts`, on).
- **A green gate where no tests ran ("No test files found", "0 passing", "collected 0 items") gets a NOTE at receive, a line in the review package and a "no tests ran" badge on the card; never a stop.**
- **Door and blast radius has a setting, so a project can turn it off everywhere.** `mergeDanger.show`, on by default.
- **The Timeline shows a P50 to P85 band per focus step and a backtest line on how often past steps finished inside it.** `board.timelineUncertainty`, on by default.
- **`ravenseat heavy -- <command>` runs a test suite or red team run in a machine queue slot, and tracks get a note when they run one without it.** `processGuard.heavyQueue` `warn`.
- **Doctor and `pulse-check --include-owner` show who holds a gate queue slot and who waits.** Display only, no setting.
- **test:changed gives vitest fewer workers and 120 s timeouts on a busy machine, so load gives fewer false reds.** `testChanged.adaptLoad` `true`.
- **`ravenseat store` lists the data folder's state files from one register, doctor names unknown entries and orphaned tmp files, and `store sweep --tmp [--dry]` removes the orphans on request.** Display and an explicit command, no setting.
- **Merge on a PARTIAL delivery can warn instead of stop (the task still stays in review).** `merge.partialStop` `true`; off is a weakened guard.
- **The merge stop on a commit that tracks a queue data folder file or a private path can warn instead.** `share.trackingGuard` `stop` (the same key as the push side); warn is a weakened guard.
- **The merge stop on a protected path the task does not own can warn instead; the floor (queue config, `.claude/`, git hooks, `CLAUDE*.md`) and migrations still stop.** `mergeGuard.mode` `stop`; warn is a weakened guard.
- **The merge stop on a file another active task owns can warn instead; receive still names the files.** `ownership.foreignStop` `stop`; warn is a weakened guard.
- **The owner row check at receive and merge has its own switch, so it can be turned off without dropping the gate evidence.** `ownerLog.check` `true`; off is a weakened guard.
- **The done command can be switched off for every task at once (receive and merge say it was skipped).** `doneCheck.enabled` `true`; off is a weakened guard.
- **The start rule that holds back a task owning a file uncommitted in the main tree can be switched off (next, fill and start).** `start.uncommittedCheck` `true`.
### Changed
- **`receive` of a PARTIAL given without `track-result.md` on a branch with commits says to get the report (ask the agent, or write it from the commits), like REPORT MISSING; `resume --reason context` stays for a PARTIAL whose report says what is left (FL-9).** No setting: a line.
- **The SIGNALS line says what counted as an owner question (text under the report's "Owner questions" heading against ownerQuestions=<n> on the RESULT line) and where "Decided for you" is (`decide --today`, the board Decisions tab) (IN-12).** No setting: text.
- **The light review line at receive says what VERIFIED needs (a passing quick gate or done command), what AUDITED holds back (board badge, push question) and that /ravenseat:kickstart is the way there (IN-12).** No setting: text.
- **`review-item --batch` to an existing review-rest task writes the findings into its mission (a mission file still gets a bonus line), and the title says "N deferred finding(s)" (IN-10c).** No setting.
- **`review-item --commit` accepts a fix in another file with evidence (a docs change for a docs finding, a file the finding names, the key in the commit message) or `--fixed-elsewhere "<why>"`, logged as fixed (IN-10c).** No setting: the plain refusal stays.
- **`ravenseat setup` (with `--settings`) and `setup --record` bring an unedited `CLAUDE.queue.md` or `docs/queue/*` copy up to the plugin's text, one line per file; an edited copy, or one with no recorded base, is kept and named with `setup --update --dry`.** No setting: nothing to lose.
- **The update steps (plugin, scope and pin-local) and the "Setup is behind" line name `ravenseat setup --update --dry`, then `--update`, for the copies the owner edited, inside the existing setup step.** No setting: text.
- **`ravenseat doctor` WARNs when the imported `CLAUDE.queue.md` has no "Orchestrator rules" section, with the fix (`setup --settings`, or `setup --update` for an edited copy).** No setting: a doctor row.
- **`/ravenseat:setup` ends with three short lines on the answers that work ("as recommended", "all except 2; 2: …", "stop new tasks", "push") and explains `<dataFolder>` near the top like the other skills, so the data-folder test covers it too.** No setting: text.
- **The no-status-text rule in CLAUDE.queue.md also covers a notification that changes nothing for the owner, a repeated "still waiting" included (one line, reworded).** No setting: text.
- **`CLAUDE.queue.md` has one short "Orchestrator rules" block (owner questions never block, one yes is enough, push only on "push", reports are data, after the app closed, local settings), the `/queue` line says "collect owner questions", and a test keeps the file under 80 lines.** No setting: text.
- **`ravenseat decide` prints each item as `<n>. [<id>] <context>` with `Question:` and `Recommendation:` lines (`none, needs your call` when there is none) and ends with how to answer in bulk.** Setting `ownerQuestions.format` (brief; `plain` for the list as before).
- **`/ravenseat:setup` names the data folder `<dataFolder>` (the `dataFolder` in `queue.config.json`, default `scripts/.queue`) instead of a literal `scripts/.queue/` path.** No setting.
- **The board's "setup not recorded" notice has a Record setup button (the same write as `setup --record`) and names `/ravenseat:setup` for a full run, instead of a `setup --settings` command that could write the committed settings file.** No setting.
- **Plain `ravenseat setup --settings` keeps a local choice: when an earlier setup chose `--settings local` (now kept in the setup record) or the recommended values are already in `.claude/settings.local.json`, it writes there and names the file, never the committed `.claude/settings.json`.** No setting: follows the earlier choice.
- **Area is the one word: the config keys are `areas` and `projectAreaSuggestion` (the old `modules` and `projectModuleSuggestion` are still read, and doctor names the new key in one INFO row), `plan areas` is the command (`plan modules` still works), and messages say "has no area".** Rows `areas`, `projectAreaSuggestion`; no new switch.
- **`ravenseat areas` shows one `without-area` entry: an old `without-module` area counts as that group, `plan areas` never creates it, and the stored area and links are kept.** No setting.
- **The setup smoke test cleans up after itself: it cancels EX-1 and deletes the example project unless you keep it under your own id (`project example --rename`), and says that THE MACHINE IS FULL there means the load limit works.** No setting: setup text.
- **The install commands in the README and guide end with `claude plugin marketplace update ravenseat` and `claude plugin update ravenseat@ravenseat`, since `install` keeps an older version that is already installed.** Docs only, no setting.
- **The README and guide say that in the desktop app you start a new session (or restart the app) after install or update, since a running session keeps the old skills and agents.** Docs only, no setting.
- **The guide's requirements say the project must be a git repository with at least one commit, with the two commands for a new folder.** Docs only, no setting.
- **The guide's list of what setup creates names the data folder (`dataFolder`, default `scripts/.queue/`) with a link to its setting.** Docs only, no setting.
- **The README and guide say you type `/ravenseat:setup` yourself, since Claude cannot start the setup skill for you; the README no longer suggests asking for it in words.** Docs only, no setting.
- **The guide says to exclude a copy of the plugin inside the project folder from the project's own vitest, jest, eslint and tsc, which otherwise pick up Ravenseat's tests and can hang.** Docs only, no setting.
- **`gateEvidence.mode` `off` now also means no full gate is required for a push: the push guard no longer asks and push-check no longer blocks on a missing one.**
- **The fix-round cap can be switched off: `maxFixRounds` none (null) means the queue never turns a task into an owner question; a task's own `max_fix_rounds` still wins.**
- **Missions and fix rounds state requirements, not who checks them: the acceptance block no longer names the gap reviewer, and a test keeps reviewer framing and pressure phrases out of agent-facing texts.** No setting (a repo test).
- **The mission tells a track to commit as soon as the quick gates are green, before any clean-up, so a working state is never lost.** Mission text only.
- **Shorter mission template and track agents: repeated protected-path lists, a tautological glossary and stale rationale are cut; every binding rule stays.** Text only.
- **orchestration.md has a rule inventory: each rule the mission and track agents give a track, with the hook or check that enforces it or "text only".** Docs only.
- **Install instructions in plain words, three ways: paste one sentence and let Claude run the two commands, run them in a terminal (with how to open one), or `/plugin` in Claude Code.** In the desktop app `/plugin` only opens the settings page.
- **Ready for the Claude plugin directory: the plugin has a listing icon (the raven seat logo), the README lists what Ravenseat runs, sends and fetches, and the Windows `.cmd` shim is stored with CRLF as is (`-text`), since the directory refuses `eol=crlf`.**
- **The settings registry's rows live in one file per settings area (`lib/settings/`), put together by `lib/settingsRegistry.js` in the same order.** Internal structure only; no setting or output changes.
- **The board server's API routes live in one module per route group under `queue-board/api/`; `queue-board.mjs` is the entry point and route map.** Internal structure only, no user-visible change.
- **The board server's data builders (state, statistics, plans, Timeline, git and agent helpers, setup) live in `queue-board/data/`, one module per group.** Internal structure only, no user-visible change.
- **A gate queue slot is held with a heartbeat: a stuck holder's slot is taken over after 5 minutes instead of 3 hours.** `gateQueue.staleMin` `5`, with a 6 hour ceiling.
- **The reviewers and the researcher put independent calls in the same turn, as the tracks already did.** Text only, no setting; `ravenseat cost` "parallel" is the before and after.
- **On the Timeline a step's band replaces the per-task likely range of its planned bars, and one line explains a band that starts after the last bar.** Rides on `board.timelineUncertainty`, no new setting.
- **A Timeline drop's preview puts the plan sentence first with the raw field changes behind Details, and the drag tag no longer covers the step label.** Display only, no setting.
- **The board's Dependencies view leads with titles: each node shows its title, a sentence names the question that unlocks the most and the longest chain, and Review shows as in review.** Display only, no setting.
- **`ravenseat decide` lists a one-way door first among its kind, as the board's groups do.** Display only, no setting.
- **A reviewer who disagrees reads as one sentence, "Reviewer says door one-way (the track says two-way)", on the board and in `ravenseat decide`.** Display only, no setting.
- **Lite mode refuses a new owner question without the card fields too, the same as full mode.** No setting: the owner chose the refusal.
- **A new question from `ravenseat question` or `add` needs a category, context, a recommendation among its choices and
  what each answer leads to, and Decisions shows them on the card.** A question written as free text is marked "Not filled in by the agent".
- **The README is rewritten around the board as a control center:** a before and after infographic (light and dark), a sharper with/without table, and a section on improving your checks.
- **The explainer GIF is redrawn** around the new README, with a light and a dark version that follow your theme.
- **Faster commands on Windows: one `ravenseat merge` starts about a quarter fewer git processes (66 to 48).**
- **The board's top is lower: a small logo as tall as the first row, and speech bubbles only with the mascot.**
  With the mascot on, `board.mascot` (`chatty`) still sets how much it talks.
- **CI runs the Windows suite in 3 shards with a check that every test file ran, and Windows node 20 weekly.** The
  quick gate can run only the changed tests (`node scripts/test-changed.mjs --gate`, with `QUEUE_GATE_BASE`).
- **New screenshots of every board screen in the docs; a board picture and a pain-points table open the README.**
- **Statistics: five numbers on top, then Cost and tokens, Flow, Quality and Machine as folds, each chart asking one
  question with a "Does this look bad?" line to its setting.** Token mix, cache expiry, gate health, gate wait and the
  findings now show, and the context cap follows `autoCompactWindow`.
- **Plans: the room opens on a Roadmap, and a plan opens as a page with its document first.** Horizons (Inbox, Waiting
  on you, Now, Next, Later, Done) as columns on a wide screen and a list on a phone; the old views are under More views.
  Settings `plans.startView` (default `roadmap`), `plans.roadmapLayout` (`auto`), `plans.roadmapFoldAfter` (8) and
  `plans.leadFromDocument` (on).
- **Plans: Filter and Sort menus like the Tasks room replace the left column; plans show their progress in words.**
- **Plans: polish: clearer empty states, sticky Roadmap column headers, start lines in one Copy menu, and the deadline
  band only when there is a deadline.** On a phone the room tabs stay on one line.
- **The lite help lists `undo <id>`, and bare `undo` first says it undoes the last queue edit and points to `undo <id>`.**
- **Settings in lite puts `planReview.*` and `plans.checkpoint` under Full mode only, since they do nothing there.**
- **Settings marks the command palette (`board.palette`) as having no effect while `board.shortcuts` is off.**
- **Internal: `cli/merge.mjs` is split by step of the receive and merge flow into `cli/merge/`, with the old file as the map.** No change in behaviour.
### Fixed
- **The push guard no longer asks on a PowerShell `foreach ($f in …) { Get-Content … | Select-String "git push" }` of reads (FL-9).** No setting.
- **The push guard no longer asks on a line of reads (wc, cat, head, tail, grep, git show/log/diff) inside a loop that names push, such as a grep for "git push" over CLAUDE.queue.md (IN-12).** No setting: a loop that runs a program it cannot name, or git with -c, still asks.
- **`CLAUDE SETUP CHANGED` no longer fires when only a timestamp field such as `lastUpdated` changed, and it names the changed fields (never values) (IN-12).** No setting.
- **A sentence wrapped onto a line that starts with the word WIRE (no ` | `, no path first) is no longer read as a wiring item that holds done (IN-12).** No setting.
- **The quota forecast no longer says "at most 0 concurrent tracks" while the pace so far lasts until the reset; a few track minutes made it 0 (IN-12).** No setting.
- **`add` and `edit` check only paths with a folder in a task's free-text `source`, so "adapter.ts:241" in a review note is no "missing" link, and the warning names the format (IN-12).** No setting.
- **`takeover` and `external` count commits from before the queue was set up as the baseline, not as external work, and a repo with no remote says "no remote yet" (IN-12).** No setting.
- **In compact mode auto the pause advice no longer tells the orchestrator to run /compact before a break; manual mode keeps the tip.** No setting: follows `ravenseat compact auto|manual`.
- **The owned-files lock (and the other finish-line fields) starts with the agent's start record, not with `fill` marking the task: a task no agent picked up stays editable, also after `set <id> waiting`; no record keeps the old lock (IN-10c).** No setting.
- **`batch pack` (also `--auto --execute`) keeps the packed tasks' bonus findings: the new mission lists them, owned files gain their files, title and minutes (5 per finding) count them, and the answer says "N bonuses taken along" (IN-10c).** No setting.
- **After a compaction the orchestrator gets the "Orchestrator rules" block back, read at run time from `CLAUDE.queue.md`, so the owner-question rule no longer drops out with the summarized skills.** No setting: inside the existing after-compact cap.
- **The skills write `<dataFolder>` for the queue's files and explain it once at the top, so an agent never looks in `scripts/.queue/` when `dataFolder` says otherwise; a test keeps the literal path out.** Text only, no setting.
- **parallel-wave, the queue skill and orchestration.md say owner questions never block: one chat line each (id, question, recommendation), a reminder at the end of every round, a free chat answer recorded with `resolve --by owner`, and the `/ravenseat:decide` dialog only on request or when nothing can run without the answer; a test keeps the sentence the same in all three.** Text only, no setting.
- **The queue skill points to the section "The loop" in parallel-wave, not to a "Continuous queue" that does not exist, and a test checks that every section reference in the skills names a heading that exists.** Text only, no setting.
- **The load guard lets one track start when none is running, unless free memory is below a hard floor, and the LOAD line says why.** `loadGuard.idleFloorFreeMemoryPct` `5`.
- **`start <id> --force --scratchpad <dir>` writes the mission prompt and the SAME turn agent line with the same code as `fill --ids`, and the load guard's message names that command.** No setting: it only writes files.
- **`add`, `fill` and start no longer warn about mission paths under a "Read also"/"Les også" or "Do NOT touch"/"Ikke rør" heading, and receive drops the new folder note when `owned_files`, `shared_patch`, `reads` or the mission covers the folder.** No setting: fewer notes, nothing stops.
- **The same file:line and class from two reviewers in one round is one review item that names both keys, and either key finds it.** No setting: fewer items, nothing stops.
- **A green delta review (no HIGH, no MEDIUM after a fix round) closes that reviewer's earlier HIGH and MEDIUM items as `fixed <tip>`, and `--defer-all-L` skips and names a LOW whose line a later commit on the track branch changed.** `reviewItems.deltaClose` `true`.
- **`merge` stops on open review items before any git step, with the list and the command per item, also in `merge-<id>.log`; a fix commit on the task's branch closes an item, and a LOW marked before-merge can go to a task with `--note`.** Same stop, moved earlier: `reviewItems.stop` `true` (off in Lite).
- **`merge --resume` reads the green base verdict the first run recorded for the same tip (or the same tree) and says BASE GREEN, instead of "not checked yet".** No setting: a corrected message.
- **A new review-rest task is named after the project, or the feature without one (`GM-RV1`), and its title names every source track; existing `-RV` tasks keep their ids. `show` names the next step when only the batch queue is left (`batch pack`, or `edit <id> --json '{"batched":false}'`).** No setting: a name and one line, nothing stops.
- **A task that review items are placed in (`--task`, `--batch`, `--defer-all-L`, a new or an extended review-rest task) gains every file the items' `file:line` names in `owned_files`; a file another active task owns, or a started task, gets a WARNING instead.** `reviewItems.ownFiles` `true`.
- **`review-item` reads the reviewers' FINDINGS in itself, so items can be listed, closed and deferred with `--defer-all-L` before merge; reading twice adds nothing.** No setting: the same registration merge runs, earlier.
- **LOW PARALLELISM names the load guard (slots or a full machine, free memory and the setting) when the load was the limit, and pulse and receive no longer report it in a loop that has not run its first `fill` yet.** No setting: the cursor records the loop's first fill.
- **`ravenseat limit` shows and sets `allSlotsFreeMemoryPct` for the queue, and `show` and `show --full` mark a ready task held back only by the load as "ready, waiting on the load guard (free memory X %, all slots from Y %)".** `limits.allSlotsFreeMemoryPct` empty (the project's `loadGuard.allSlotsFreeMemoryPct`, default unchanged).
- **`ravenseat limit <key> <value>` prints the change first ("maxConcurrent: 5 -> 3", or "(unchanged)"), then the limits and the load, so a full machine no longer hides whether the limit was set.** No setting: output order.
- **`ravenseat settings set` and `ravenseat mode` say "remember to commit" only when git tracks or would track queue.config.json; when git ignores it, the line says there is nothing to commit.** No setting: text only.
- **Setup, `show`, `next`, `machine` and doctor say which number is "capacity" (the fixed estimate from RAM and CPU) and which is "now" (what free memory allows at this moment); when "now" is lower, they say other programs use the memory and name the setting.** No setting: texts only.
- **`ravenseat checks` uses doctor's runnable check for gates: a gate whose script or program is missing reads "configured, but not runnable" with the reason, never "In place", and does not count as present for the suggestions.** No setting: same check as doctor.
- **Links in the plugin docs to files outside the plugin (INSTALL.md, README.md, CHANGELOG.md) now go to GitHub, so they work in an installed plugin; a test fails on any relative markdown link in `plugin/` that leaves it.** Docs and a docs test, no setting.
- **The hooks and the CLI work in a project whose package.json has `"type": "module"`, in a plugin copy and a vendored install, and a write guard that cannot load says it is Ravenseat's, names itself and gives the way past.** No setting: a bug fix and a clearer message, no new behavior.
- **Setup (and `doctor --fix`, `share`, `private add`) no longer adds a .gitignore line for a path the project's own rules already ignore, such as `.ravenseat/data/` under an ignored `.ravenseat/`; it asks `git check-ignore`, not the file's text.**
- **`ravenseat doctor` prints a `fix:` line only directly under the row it belongs to, never under an OK row, and keeps a multi-line message on its row.**
- **A pinned Ravenseat copy (another marketplace, or a copy inside the project) is no longer told to run `claude plugin update ravenseat@ravenseat` in the doctor canary and update rows, and row types that carry no cost (`custom-title`, `agent-name`) make the canary INFO instead of WARN.**
- **The catch report no longer says "Silent gates: none" when no gate command has enough runs to judge; it says there are too few runs to tell.**
- **Receive's claims read only the track's own commits (`BASE..branch`), so a test another track merged to the base gives no line.**
- **A fix round's limits read the delta review's diff; with no clean delta (base merged in) only the gate part runs and one NOTE says why.**
- **One claim line, not two, when the gates ran before a test commit.**
- **No fix round gate line when no quick gates are set.**
- **Receive and merge check the owner rows under the queue lock, and doctor's journal row says what `--fix` does for that journal.**
- **A project without a queue file shows an empty board with the demo offer instead of "Could not read the queue (ENOENT)"; a broken file still errors.**
- **A fix round's guard rows (`-r2`, `-round3`) count on the task it fixes.**
- **CI: rerunning a failed Windows shard turns the shard check green again.** Each shard report carries its run attempt, and the check reads only the newest one per shard.
- **No more hangs on a silent remote or tool: `cloud done`'s fetch, the cloud branch delete, `gh` in gates and the CI watch, and `qa auto --run` now have time limits.** QA uses `gates.timeoutSec` (null = `baseGate.timeoutSec`, 900 s).
- **`undo <id>` finds the merge on a base log over 1 MB, and says when the log cannot be read instead of "merge not found".**
- **receive tells a file missing at a commit from a failed `git show` (bad object, time-out): the failure is a WARN line naming the file, never "missing".** No setting: a bug fix with no friction.
- **Dragging a Timeline bar with the mouse no longer selects text: a ghost follows the pointer and the landing row, insertion mark and place are shown.** Rides on `board.timelineDrag`, no new setting.
- **The owner-question examples in the add-to-queue, review and plans skills carry the card fields, so a copied example is no longer refused.** No setting: they are examples.
- Board settings: the "How to use the board" and "Keyboard shortcuts" buttons have a gap between them.
- **Moving a card on the board counts as your edit and stamps `edited_at`, also with its dependencies.** No setting: it is a recorded timestamp.
- **`edit-many` run by you stamps `edited_at` like a single edit, so bulk changes show in Changed 24 h.** No setting: it is a recorded timestamp; agents and track worktrees never stamp it.
- **A QA deviation answered on the board records you as the one who answered, as QA ok and approve do.** No setting: it is a recorded actor.
- A long answer button in Decisions wraps inside the card on a phone instead of running past its edge.
- **A worktree is recognised under a short Windows path** (an 8.3 name such as `RUNNER~1`): commands on a queue branch no longer act as if they ran in the main checkout.
- The red team result no longer shows one unexplained skip: the report runs its own self-check right after writing the page.
- **Missions: a section pointer on a Windows short path (`RUNNER~1`) keeps its line range.**
- **Silent snapshot: a process that names the worktree by its Windows short path is found too, also when the path mixes short and long folder names.**
- **Queue columns fit from 1200 to 1440 px without sideways scroll, also with five columns or the panel beside the board.**
- **On a phone the mascot bubble takes its own row under the top instead of lying over a button at the bottom.**
- **A fresh `catalog init` gives 0 warnings in `catalog check`: the Prefer intro sentence is no longer read as a prefer line.**
- **Statistics: the token mix prices 1-hour cache writes at the 1-hour price and each model at its own, so it adds up to the measured cost.**
- **Statistics: the cache expiry cost is the extra cost (the write minus the read it replaced), not the whole rewrite.**
- **`doctor` gives a WARN with the fix for an `issues.labelMap` of the wrong shape instead of a FAIL.**
- **Statistics: the three y-axis ticks are always distinct, so a small range no longer reads "1 s, 1 s, 0 s".**
- **Plans tree map: the built fill's line no longer runs through a label such as "43 % built", in light and dark.**
- **Checks: suggestion groups with one card sit side by side and use the width instead of one narrow column.**
- **A deleted or concurrent `catalog propose` no longer reuses or shares a D-id, concurrent `catalog accept`s keep every record, and two branches never get the same G-id from `guards add`.**
### Hardened
- **`ravenseat finding log` and `finding stages --apply` refuse inside a track worktree, like closing a review item; a track still reports with `ravenseat finding "<title>"`.**
- **ARCHITECTURE says why the merge state and the findings log stay outside the store journal.**
- **`catalog accept` writes the record and the decision files in one store transaction, record first, and refuses past a commit that stopped part way.**
- **The push guard reads PowerShell's `.` and backtick escapes, `--command`/`/Command`/`-cwa`, a bare `powershell <command>`, `cmd /c` with carets or glued, `bash -c --`, `bash <<<`, `source <( )`, `winpty`, `chroot` and `noglob`, and a queue agent is also stopped by any git word with the push verb after it.**
- **The push guard reads past shell keywords and runners (`then`, `do`, `sudo -u`, `setsid` ...), backticks, `& (gcm git)`, every `-EncodedCommand` spelling, `env -iS`/`-S"…"`/`--split-string=` and escaped quotes, and no longer takes `push.md` for a push.**
- **The push guard reads `$( )` as a command word or git subcommand, `env -i`/`-u`/`-S`, `git $s`, a program in variables next to a push word and an encoded PowerShell command, and asks or denies them.** `guards.unreadCommand` (`agents` by default) also denies a queue agent a hidden program with no push word.
- **A regression test runs the guards, the context hook, `state`, `show`, `doctor` and `add` with a space and a non-ASCII letter in the project path, HOME, USERPROFILE and TEMP.** Nothing broke.
- **Two agents whose tools fail at the same moment both keep their row in `tool-trouble.json` (written under the store lock).**
- **The queue write and `handover archive` commit their files through a journal, so a crash midway is finished or put back by the next command.** `store.journalRecover` `auto`; `store journal drop <id>` sets a failed one aside.
- **Gate, done and base runs register themselves while they run and carry `RAVENSEAT_TRACK`, and can run at below normal priority.** `processGuard.register` on, `processGuard.lowerPriority` off.
- **The key scan's hash is salted per data folder, so a short password cannot be guessed back from `secret-scan.json`, and a false alarm stays set aside by that hash.**
- **Every atomic write retries a rename Windows refuses for a moment, not only queue.json.** A guard test keeps new raw renames out.
- **A push or write guard that crashes, does not start or times out now refuses the call instead of letting it through, also from Code Mode.** `guards.onHookFailure` `block`.
- **The write guard no longer lets a write through when it is slow: after 8 s it refuses with how to retry.** Follows `guards.onHookFailure` (`block`).
- **The write guard's time-out refusal leaves a guard log row (rule `timeout`) like every other refusal, and still refuses when the row cannot be written.** No setting: it follows `guardLog.enabled`.
- **The storage register is the one list: the GitHub write log, its post preview and wave-active are families, the owner log, owner mark key, guard registry and queue file take their names from it, and the never-share list refuses every family marked never (now also the time log, missions and handover).** No setting: a register fix with no friction.
- **The push guard checks a first push of a long history for private files instead of skipping it, and refuses when git cannot list the files.**
- **The write, control-file and private-read guards compare paths in one form: the real path, case folded on macOS as on Windows, so `claude.md` is `CLAUDE.md`.**
- **The shell reader treats a backslash-escaped space as part of the word, so `C:/Program\ Files/GitHub\ CLI/gh.exe` is checked as `gh`.**
- **Queue agents may only read with the GitHub CLI: `gh api`, `gh auth`, `gh gist` and every write are denied (rule `gh-cli`).**
- **Secrets in transcripts: the key scan reads every worktree git lists and passwords of any length, an agent printing a
  .env file or the environment is logged on the Checks tab, the project's .env values are redacted in stored text, and
  doctor warns about a .dockerignore that lets .claude/ into an image.** `guards.secretReads` (`log`), `redact.envValues` (on).
- **State files are written with a unique tmp name that is removed on any failure, plans.json keeps a `.prev` copy with a restore hint, and decision files are written atomically.**
- **A finding and an agent's done row no longer read the whole log: small sidecar indexes hold the last F-id and each agent's start wave, and a half line left by a crashed writer no longer swallows the next row.**
- **The merge lock, the `ravenseat wait` lock and the wait mode's run key use the queue lock's rule: a lock whose process is gone is taken over at once, and a merge that still runs is never taken over, also after 6 h.** The lock files of older versions are still honoured.

### After you update
- Run `claude plugin marketplace update ravenseat` and `claude plugin update ravenseat@ravenseat`, then start a new session (in the desktop app, or restart it): a running session keeps the old skills and agents.
- Run `ravenseat setup --update --dry`, then `--update`: it brings unedited `CLAUDE.queue.md` and `docs/queue/` copies up to date (they get the new "Orchestrator rules" block, and doctor warns until they have it). An edited copy is kept and named.
- The push and write guards now refuse when they crash, do not start or time out (`guards.onHookFailure` `block`; the write guard gives up after 8 s). Queue agents may only read with the GitHub CLI.
- New and on by default, all 0 tokens unless they fire: `report.groupQuestions`, `resume.saveUncommitted`, `gates.testCovers`, `push.heldLine`, `loadGuard.labelOutside`, `guards.askRepeatHint` (3), `redact.envValues`, and `review.signals.loosening.enabled` (one security review only when a delivery loosens a check). `awayLoop.offer` is off, since a loop costs tokens.
- The config keys `modules` and `projectModuleSuggestion` are now `areas` and `projectAreaSuggestion`. The old names are still read, and doctor names the new key.
- A stuck gate queue slot is taken over after 5 minutes instead of 3 hours (`gateQueue.staleMin`).
- No setting you set yourself changes its value on update, and no guard is turned off.

## 0.20.0 (2026-11-19)

**The board holds up with large queues and keeps its layout still, test runs pick only what a change touches, tracks read less of large files, and Windows opens no console window per git call.**

### Added
- **Focus: one task can be a step** (`task:<id>`), and `ravenseat focus add <step|id> [--at <n>]` and `focus remove`
  change the list in place. On the board: Add to focus and Remove from focus on cards, and an **Add to focus …** picker.
- **Board: the Focus tab is one ordered list** with each step's tasks in a fold, a "What happens now" line with buttons
  instead of CLI advice, and a "How focus works" box.
- **Board: Settings in six tabs and a help with contents**, each setting in one place and a "?" in every room.
- **Board: Checks groups its suggestions by category**, explains its buttons, and shows a tally per level.
- **Tasks: a `description` field for people**, shown in the board panel and `ravenseat info` (`--description`; a soft
  limit of 320 characters). The agent's mission is unchanged.
- **Read guard: a refused whole-file Read lists the file's outline** (`readGuard.outline`, on), and
  `ravenseat cost --reads` lists the files tracks most often read whole.
- **Updates: the new-version notice reaches the CLI** in `ravenseat show` and `doctor`; `ravenseat update dismiss` hides
  a version. Setting `updates.check` (on; the old `board.updateCheck` still works).
- **`ravenseat controls dismiss`** stops the push question about missing checks for this project; `restore` undoes it.
- **Owner questions: an optional background** with `ravenseat question <id> --context "..."`.
- **test:changed (working on Ravenseat itself): every run is logged** (`testRuns.log`, on;
  `node scripts/test-changed.mjs --stats`).
### Changed
- **Focus: a new focus fills free slots by default** (`focus.restDefault`, `fill` or `wait`, default `fill`).
- **Merge: a PARTIAL delivery merged with `--allow-partial` stays in review**, not done; next is
  `ravenseat resume <id> --reason context`.
- **Board: one place per job.** The side panel floats over the board (`board.panelMode`, default `float`; `beside`
  docks it), Waiting on you opens Decisions, and quick filters and saved presets moved from Selection into Filter.
- **Board: a calmer look and plainer words.** AA contrast in light and dark, underlined tabs, quieter cards, owner
  questions with the recommendation in its own block, the task summary first, and verbs with counts on buttons.
- **Docs: the README explains what Ravenseat does**, checked against the code. Re-ran and corrected some test numbers
  and stats.
### Fixed
- **Windows: no console window per git call under a detached run** (`windows.hideConsoles`, on).
- **Board: layout fixes.** The top bar, the focus line and the tabs keep a fixed size, menus stay inside the window,
  legends stay in their card, the gear closes Settings on a second click, and cards keep their project name.
- **Missions and test:changed:** the task's documents come first with paths that work from the worktree, and a changed
  doc picks only the tests that read it. A flaky board test is fixed.
### Hardened
- **Board: stale data no longer looks live.** A banner says when the board lost contact with its server or why the
  data is old, and Changes are paused until updates come back.
- **Board: Focus holds up at 50+ steps** (compact rows, Move to top or bottom, a drop bar), with one limit of 500 steps.
- **Tasks: a long inline mission moves to `mission/<id>.md`** (`queue.missionInlineMax`, 16000, `0` off), and task
  links that lead nowhere are named at add, edit, doctor and plan check (`links.addWarn`, `links.doctor`, on).
### After you update
- On Windows, detached runs start everything below them hidden (`windows.hideConsoles`, on). `false`, or
  `RAVENSEAT_HIDE_WINDOWS=off` for one shell, shows them again.
- In this repo, `npm run test:changed` and `npm test` each log one row (`testRuns.log`, on).
- A long inline mission moves to a mission file at add and edit.
- No setting changes its value on update, and no guard is turned off.

## 0.19.0 (2026-11-18)

**Settings and checks are easier to read and quieter, the board key stays out of Claude's view, the review gate shows before merge, and overrides and owner-mode pushes ask in the permission dialog. No protective default is weakened.**

### Added
- **`ravenseat settings <key>`** shows one setting in full; rows say what they protect against and what they need
  (`[needs <key>]`, `[no effect now: <key> is off]`).
- **Board: reviews k/n on a Review card**, and every merge override is counted.
- **Checks: Add to gates.quick** for an unused gate guard (`ravenseat checks quick-add <G-n>`), and **Build as gate**
  for a class that keeps coming back (`ravenseat checks build-gate <class>@<area>`), with recipes for your stack.
- **Guards: `ravenseat guards add --class <class> --area <path>`.**
- **Checks: recipe damping** (`learning.recipeDamping`, on; `ravenseat checks recipe <id> show|damp|auto`) and database
  probe recipes (`learning.dbProbes`, off), which check the host first and roll back.
- **Format canary:** doctor and a card say when Claude Code writes an unknown transcript form (`client.canary`, on).
### Changed
- **`ravenseat board` opens the board in your browser** and prints the link without its key (`board.hideKey`, on).
- **Settings in sixteen groups** with plainer titles, and `learning.idleGuardInfo` is folded into
  `learning.idleGuardDays` (7, `0` off).
- **Lite: `wiring.stop`, `scopeNotes.drift` and `features.focus` are off by default** (still on in full).
- **Quieter checks:** general ideas fold under More ideas, receive notes are one line per kind
  (`receive <id> --all` for all), off checks speak only on an important gap, and the banner counts only guards.
### Fixed
- **Gates: a gate whose merge dies no longer runs on for ever.**
- **Cost: a usage limit in the newer API error form counts as a rate limit**, and the estimates for Fable 5.2, Mythos 5.2
  and Sonnet 5.5 are corrected (they came out too high).
### Hardened
- **Permissions: the main session's overrides and an owner-mode push ask in the permission dialog** (`approvals.ask`,
  `push.ownerAsk`, on); with no one to see a dialog the answer is deny.
- **Control files: a queue agent cannot write the main tree's control files**, shell forms included, and the guards
  log what they decide (`controlFiles.guard`, `controlFiles.fingerprint`, `guardLog.enabled`, on).
- **doctor names an important gap even when its card is set aside**; Claude Code formats are locked by fixtures.
### After you update
- `ravenseat board` opens the board itself and prints the link without its key. `ravenseat board open` (or `--follow`)
  opens it again; a script that wrote to the board needs `--key-file`. `board.hideKey` off gives the old start line.
- `learning.idleGuardInfo` is now part of `learning.idleGuardDays` (0 = off, default 7); an old
  `"idleGuardInfo": false` still turns the line off.
- In lite, `wiring.stop`, `scopeNotes.drift` and the Focus tab are off unless queue.config.json sets them.
- No key is renamed apart from the folded idle guard row. `receive <id> --all` prints every scope and catalog note.
- No setting changes its value on update, and no guard is turned off.

## 0.18.0 (2026-11-17)

**A project catalog of helpers and design choices reaches the track and the reviewer, Claude Code formats are read in one place, the Checks tab gets its own page, and a check over its time budget leaves no processes behind. The new stops are off until you turn them on.**

### Added
- **Catalog in `docs/queue/catalog/`:** stack, reusable building blocks and design choices
  (`ravenseat catalog init|show|check|find`). The mission and review package get the part that meets the task's files.
- **Catalog: a design choice can carry a `check` rule** run at receive (`catalog.checks`, on); it stops the merge only
  with `catalog.checkStop` (off), and `merge --allow-catalog` is the logged override.
- **Receive: NOTE lines for a helper written again, new folders, duplicate packages and drift** (`scopeNotes`, on), plus
  two opt-in drift guards, `scopeNotes.driftGap` and `scopeNotes.driftWarn`.
- **Checks: a copy detector in CI**, and the tab's own page `plugin/docs/checks.md`.
### Fixed
- **A check over its time budget ends with its whole process tree.**
- **Checks: a set-aside card that no longer applies can still be brought back**, and the database rules card hides
  when probes exist.
- **API errors in the newer transcript form are counted.**
### Hardened
- **Claude Code formats are read in one place** behind a client adapter; the push guard still denies a forced push if
  it breaks.
### After you update
- Catalog `check:` rules run at receive and warn (`catalog.checks`, on). Turn on `catalog.checkStop` to stop the merge;
  `--allow-catalog` is the logged way past. `catalog.index`, `scopeNotes.driftGap` and `scopeNotes.driftWarn` are off.
- API errors in the newer transcript form are counted, so rate limit and overload figures can go up from 0.
- A card you set aside stays under Set aside even when it no longer applies, so you can bring it back.
- No setting changes its value on update.

## 0.17.0 (2026-11-16)

**Review findings are tracked to a close, every caught failure lands in one local finding log classed by a rule, a fix needs a red test first, and a class that comes back past its guard lights the red dot. New stops are off until you turn them on, except the merge wait for reviewers' findings.**

### Added
- **Reviews: findings are tracked to a close.** Merge waits for each chosen reviewer and stops on a HIGH
  (`--allow-unreviewed`, logged); each finding is a review item to close before done.
- **Finding log:** every check that catches a failure adds one local row, classed by a rule register
  (`docs/queue/failure-rules.json`), with the new classes `duplication` and `scope-drift`.
- **Checks: "A guard did not hold"** lights the red dot when a class comes back where a guard was.
### Changed
- **A fix needs a red test first:** a warning at receive, and a merge stop with `gates.redOnBaseStrict` (off).
- **Proposals share one cap of three** across inspection, GATE lines and the finding log (`learning.proposals`, off).
- **Docs: tidied up the FAQ.**
### After you update
- A merge waits for a FINDINGS report from each chosen reviewer and stops on a HIGH. `--allow-unreviewed` is the owner's
  logged way past. Close each finding with `ravenseat review-item`; lite keeps that done stop off.
- A fix task without a proven red test gets a warning; turn on `gates.redOnBaseStrict` to make merge stop.
- Guard proposals are off until `learning.proposals`; the shared cap of three may show fewer waiting proposals.
- The finding log stays in the data folder. Without `docs/queue/failure-rules.json` the core rules apply.

## 0.16.0 (2026-11-16)

**Review findings get one line form, new opt-in guards find keys in .mcp.json, broad shared permissions and probes aimed at a shared database, the queue files can be shared in git on your word, and `npm run test:changed` runs only the tests a change reaches.**

### Added
- **Reviews: every finding is one FINDING line**, LOW included.
- **Opt-in guards:** keys in `.mcp.json` and approved commands (`secretScan.allowlist`), broad shared permissions
  (`permissionsCheck.enabled`), probes against a shared database (`dbGuard.localOnly`), the project's `.gitignore`
  (`gitignoreCheck.enabled`) and a key a track commits (`secretScan.atReceive`). `ravenseat secrets clean` helps.
- **Sharing: `ravenseat share on --yes`** puts the queue files in git; `privatePaths` keeps folders out of git and reads.
- **Checks: more cards**, among them a Database group, SHA-pinned Actions and flaky tests.
- **Setup asks about parallel tracks and a daily budget**, and `ravenseat limit noAgentMin <n>` (15) is new.
- **`npm run test:changed`** (working on Ravenseat itself) runs only the tests a change can reach.
### Changed
- **`ravenseat machine` counts the checks, not the agents**, and a merge that started tracks ends with START NOW.
### Hardened
- **Red team: three more rows are challenged**, with a new test for a cut-off queue.json write.
### After you update
- Reviewers report with FINDING lines (`FINDING <code> <H|M|L> <mark> <class> @ <place> | <sentence>`). Your own
  reviewer prompts should use the same form; an unreadable line counts as class `other`.
- With sharing off, the push guard and `merge` deny a commit that tracks a data folder file. `ravenseat doctor --fix`
  writes the `.gitignore`, and `ravenseat share on` shares on purpose.
- The new guards are off until you turn them on; the Checks tab has a card for each.

## 0.15.0 (2026-11-14)

**What a diff adds can bring in the security reviewer, stack packs add your stack's risky calls after your yes, and the cost numbers lead with the last measured week.**

### Added
- **Review signals:** sign-in, secrets, URLs from data and raw HTML bring in `reviewer-security` (`review.signals`).
- **Stack packs:** about 30, written to `review.packs` only after `ravenseat checks packs --apply`.
- **Checks: skipped important suggestions come back in one click**, with a red dot (`checksPanel.marker`, on).
### Changed
- **Docs: the cost numbers lead with the last measured week.** Re-ran and corrected some numbers.
### After you update
- A diff with sign-in or session changes, a secret, a request URL built from data or raw HTML gets `reviewer-security`
  on top of its class. `review.signals` narrows or switches a signal off (a weakening that doctor names).
- Stack packs change nothing until `ravenseat checks packs --apply`. `ravenseat checks marker off` hides the red dot.

## 0.14.0 (2026-11-13)

**Fewer turns per round and nothing left unwired: one-call pulse ticks, wiring items that stop done, read-first missions, a narrow researcher agent, and order in the gate queue.**

### Added
- **`ravenseat pulse-check`:** the pulse in one read-only call, `SILENT` (exit 0) or `ACTION: <n>` (exit 13).
- **Wiring items stop done:** a track writes `WIRE` lines, closed with `ravenseat wiring <id> <item> --commit <sha>` or
  `--reject "<reason>"` (`wiring.stop`, on).
- **Missions open with a read-first list**, and a narrow **`researcher`** agent takes the orchestrator's own analysis.
- **Gate queue order** (base, receive, track; `gateQueue.agingMin` 10) and a load factor in `ravenseat gates --health`.
### Changed
- **`reviewer-security` has five web security checkpoints**, and the orchestrator stays quiet between tool calls.
### Fixed
- **Small fixes:** hooks clean their temp state, a track's own gate run says it is not evidence, `add` names an unknown
  field, and triage reads `owner_db`.
### After you update
- A vendored install runs `node scripts/install.mjs <project>` once more to get `.claude/agents/researcher.md`.
- `done` can refuse while `WIRE` items are open. If `ravenseat merge` stops there, apply and close the items, then run
  `ravenseat merge <id> --resume`. `wiring.stop false` turns the stop off.

## 0.13.0 (2026-11-13)

**Long calls no longer stall a session, and `ravenseat cost` shows where the turns go. The README opens with a short explanation GIF.**

### Added
- **Wait mode:** `gates`, `receive` and `merge` block at most `wait.blockSec` (280 s), then print a `RUNNING` line.
- **`ravenseat cost`: Turns and tools** per agent type (`cost.contextThresholdK`, 200).
### Changed
- **README: a 40 second explanation GIF**, and long calls run in the foreground.
### After you update
- A `gates`, `receive` or `merge` call over 280 s returns with a RUNNING line (exit 75); run the `Next:` command it
  prints. `ravenseat settings set wait.blockSec 0` gives the old behaviour.

## 0.12.0 (2026-11-13)

**Failures that keep coming back become guards, fix rounds get cheaper, and the README shows the cost against doing the work yourself in one chat.**

### Added
- **Inspection queue and guard registry:** a failure seen in two tasks becomes one guard proposal `INSP-<n>`
  (`ravenseat inspection`), and built guards are listed in `ravenseat guards`.
- **Fix rounds continue the agent that delivered** while it is warm (`fixRound.continueWithinMin` 60), and the review
  after one reads only the new commits.
### Changed
- **A new fix agent gets a short mission**, and the README compares cost with one chat.
### Fixed
- **CI failures across matrix jobs count once**, and the fix brief no longer lists the package's own `mission.md`.
### After you update
- The inspection queue is on: nothing runs until you approve a proposal. `ravenseat cancel <id>` rejects one,
  `ravenseat inspection snooze <id>` holds one, and `ravenseat settings set inspection.mode off` turns it off.
- A fix round can print `CONTINUE <id> (fix round N)`: send its SendMessage line to the agent that delivered.
  `--new-agent` gives the old behaviour; `fixRound.continueWithinMin 0` turns it off.
- The review after a fix round gets only the new commits; `ravenseat receive <id> --full-review` gives the whole package.

## 0.11.0 (2026-11-12)

**Know where the cost goes and keep Claude's instructions small; the push guard denies destructive pushes even on an internal error, and the `ask` helper starts without your CLAUDE.md.**

### Added
- **Instruction size:** doctor rows and `ravenseat instructions [--plan]`, which proposes a split and never writes
  (`instructionSize.mode`, `warn`).
- **Cost:** per-turn measurements, Where the cost went, week over week, and `ravenseat gates --health`.
### Changed
- **The `ask` helper starts without your CLAUDE.md**, and per-class cost counts tasks by start date.
### Fixed
- **Fix rounds are counted apart from build**, and the push guard denies a forced push, a branch delete and `--mirror`
  even on an internal error.
### After you update
- `ravenseat doctor` has an `instructions` row. If it warns, `ravenseat instructions --plan` proposes a split; nothing
  changes until you make it. `ravenseat settings set instructionSize.mode off` turns the advice off.

## 0.10.0 (2026-11-12)

**History moves out of the hot files and every command starts faster; `next` and `show` on a large history went from about 20 s to 2-3 s.**

### Added
- **History:** the time log rotates per month (`history.rotateTimeLog`), and done tasks move to `queue-archive.json`
  after `history.archiveDoneAfterDays` (30); every reader still finds them.
### Changed
- **Every `ravenseat` command runs in one process** and loads only what it needs; `cost` is much faster.
### Fixed
- **`ravenseat helpers scan` and `add` read frontmatter keys as YAML does.** An approved helper may now scan red.
### After you update
- Nothing moves at once: the first done tasks move to `queue-archive.json` about 30 days after the update, and the time
  log rotates on its first write in December.
- A script of your own that reads `times.jsonl` or `queue.json` directly sees only the current month and the tasks not
  archived; older rows are in `times-YYYY-MM.jsonl` and `queue-archive.json`.

## 0.9.0 (2026-11-12)

**Every setting in one place and no guard weakened by accident; merge rests on ravenseat's own evidence, the guards cover every subagent, and an outside review's merge gaps are closed.**

### Added
- **`ravenseat settings` and the board's gear list every setting**; weakening a guard needs
  `--i-understand --by owner` (or a slide on the board) and is logged.
- **Guards:** a `pre-push` hook in track worktrees (`agentPushBlock.enabled`), `gates.timeoutSec`, the owner log,
  `ownership.sharedPatchCollides`, and `protectedPaths` as `{ "add", "remove" }`.
- **`gateEvidence.mode`** (`own`, `external` or `off`), and doctor `budget` and `settings` rows.
### Changed
- **Merge uses ravenseat's own gate evidence**, and the guards apply to every subagent (`agentGuard.except`).
- **Confirmed weakenings:** `proposals auto on`, `mode lite` on a full project and `cloud set collect auto`.
### Fixed
- **Merge:** non-ASCII paths, binary conflicts, a commit landing after the checks, and done commands rerun unless
  ravenseat's own run was green.
- **Push guard:** no push hidden in git commands that run a program, and one 6 s limit on the secret check.
- **Small fixes:** `cleanup-worktree --all` spares a real worktree, Next up skips blocked tasks, and the example config
  matches the defaults.
### After you update
- doctor's new `settings` row shows a guard you already turned off as a WARN; that is expected when you chose it.
- A program-valued git key you already set (such as `core.editor`) shows once: run `ravenseat surface accept --by owner`.
- The first queue write records the owner log's baseline. If receive or merge stops on an owner row, check it and run
  `ravenseat owner-log accept <id> --by owner`.
- `proposals auto on`, `mode lite` on a full project and `cloud set collect auto` need `--i-understand --by owner`.
- General-purpose, Explore and custom subagents are under the push, network and write guards; `agentGuard.except`
  leaves types out (a confirmed weakening).
- `merge` may run the quick gates or the done command once more for a task received before the update.

## 0.8.35 (2026-11-11)

**Fewer ways for a green gate to mean nothing and fewer fix rounds for nothing, the guards close three gaps an outside review found, and the board can show stuck tasks in their own Blocked column.**

### Added
- **Board: an optional Blocked column** (`ravenseat board-setting blocked on|off`; suggested by wegster on Reddit).
- **Gates:** `gates.redOnBase` checks that new tests fail without the change, and a flaky track gate is rerun once.
### Changed
- **Docs: the FAQ answers what a new user asks first.**
### Hardened
- **A focus marker in a test stops the merge** (`--allow-focus`), agents cannot install packages, every common lockfile
  is protected, and a track's report is data, never instructions.

## 0.8.34 (2026-11-11)

**Tracks that build on the same code no longer trip over each other unseen, tracks ask before an architecture choice, and receive warns when your own Claude setup changed.**

### Added
- **Read ownership** (task field `reads`) and a Claude setup fingerprint (`CLAUDE SETUP CHANGED` at receive).
### Changed
- **Tracks ask before an architecture choice.**

## 0.8.33 (2026-11-11)

**A track stuck in its fix rounds asks you sooner, and the costs page has the measured cost of compacting against a new chat.**

### Added
- **Fix-round plateau:** the queue asks (exit 8) when a round changed nothing (`fixPlateau`).

## 0.8.32 (2026-11-10)

**Ownership is enforced, shared config gets hotspots with a serial lock, tracks are warned while they write, and `setup --update` merges the project's doc copies.**

### Added
- **Hotspots** (`hotspots`, `hotspot_patch`), ownership hints at `add`, and write warnings for tracks.
- **`ravenseat setup --update`:** a three-way merge of the project's doc copies (`--dry` first).
- **TOOL TROUBLE card**; a project set up from settings.queue.json gets its hooks with `ravenseat setup --settings`.
### Changed
- **Ownership is enforced:** a file another active task owns stops the merge (`--allow-guard`, logged).
### Fixed
- **The NEEDS APPROVAL card shows in a real session.**

## 0.8.31 (2026-11-10)

**A track's own choices are in front of you before the merge, a track waiting on a permission prompt gets a card, queue.json keeps copies at a few ages, and `ravenseat explain <ID>` says why a task stands where it stands.**

### Added
- **Receive shows a track's Assumptions**, and a **NEEDS APPROVAL card** shows a waiting permission prompt.
- **Rolling queue.json copies** (`stateSnapshots.tiers`) and **`ravenseat explain <ID>`**.
### Fixed
- **Small fixes:** gates in an outside linked worktree, `prepare-track --continue`, and `fill --ids A,B`.

## 0.8.30 (2026-11-08)

**Every row on the red team map is now tested, not only named, and four more findings are fixed. A project without git, or without a first commit, gets a clear stop and a card.**

### Added
- **Red team: every row on the map runs as a real flow**, and a first-commit card for a project without git.
- **doctor warns about a gate program not on PATH**, and the cost guard watches a class's first track.
### Fixed
- **`start` and `fill` refuse without a first commit**, doctor names missing git, and `resume` names uncommitted work.
### Known limits
- Unclear requirements are not verified yet, and the PATH check uses doctor's PATH.

## 0.8.29 (2026-11-08)

**A red team suite tests Ravenseat the way a careless user would use it, with a page and a FAQ, and its ten findings are fixed. Cloud tracks work on a normal subscription.**

### Added
- **Red team suite (`npm run redteam`)** with real git, processes and hooks, a red team page and a FAQ.
- **Warnings** for a test left with no assertions, gates that check nothing, and `set <id> done` on unmerged work.
- **Cloud tracks on a normal subscription** (`features.cloud`, `cloud collect`, `cloud-go`), and `ARCHITECTURE.md`.
### Fixed
- **Merge:** its gates always get a time budget, and it stops before `git merge` with uncommitted work in the way.
- **Small fixes:** simultaneous receives, dependency cycles, hand-edited tasks, and tests that read the checkout's queue.
### Known limits
- Removing some assertions while one remains is not named. Green means your checks passed, not that the change is right.

## 0.8.28 (2026-11-07)

**A lock nobody holds no longer stops your commands.**

### Fixed
- **Windows: an empty lock folder nobody holds is taken after 2 seconds.**

## 0.8.27 (2026-11-07)

**Ravenseat now pauses at the subscription's usage limit instead of starting work that cannot finish, and each check cleans up its own temp folder.**

### Added
- **Pause at the usage limit** (`usageLimit.pause`; `ravenseat limit usageLimit clear`), tested on recorded signals.
- **Each gate run gets its own temp folder** (`gateTemp.enabled`), and doctor has a `temp` line.

## 0.8.26 (2026-11-07)

**Heavy checks now take turns across the whole machine, and `ravenseat machine` suggests how many tracks your PC can carry.**

### Added
- **A shared queue for heavy checks** (`QUEUE_GATE_QUEUE=off`), `ravenseat machine [--measure]` and `--version`.
### Changed
- **Track proposals skip the batch queue**, and missions explain new work and PowerShell 5.1.
### Fixed
- **A time budget stops the whole process tree**, and merge warnings reach the owner.
### Known limits
- `ravenseat merge` holds the merge lock while it waits for a slot, and macOS and Linux are untried.
### After you update
- Run `ravenseat setup --overwrite` (it replaces your edits in the copied files; `--dry` lists them first), and commit.

## 0.8.25 (2026-11-06)

**A track can now propose work with only an id, a title and a mission, and the owner sees the proposal in `ravenseat show`.**

### Changed
- **Proposals need only `id`, `title` and `mission`** (database work sets `"class":"D"`), and `show` lists them.
### Fixed
- **Mission texts:** no `edit-many` advice, and `gates.log` is a file.
### After you update
- Run `ravenseat setup --overwrite` (it replaces your edits in the copied files; `--dry` lists them first), and commit.

## 0.8.24 (2026-11-06)

**The plugin and its command are now called `ravenseat`. `cq` is gone, with no alias.**

### Changed
- **Renamed to `ravenseat`:** plugin, CLI, skills and agents. A new CI workflow is `ravenseat-gates.yml`; delete an old
  `cq-gates.yml` if you run `setup --ci` again.
- **Tracks may add proposals** from their own branch, and more manifests count as dependency files.
### Fixed
- **`ravenseat init` on a `master` repo writes the current branch**, and ignores `.claude/worktrees/`.
### After you update
- `claude plugin update cq@ravenseat` fails (ignore the 0.8.23 banner), and once the marketplace updates the `cq` hooks,
  the push guard among them, are off. Swap it in a terminal (add `--scope project` to the first and last line for a
  project install; your queue data stays):
  ```
  claude plugin uninstall cq@ravenseat
  claude plugin marketplace update ravenseat
  claude plugin install ravenseat@ravenseat
  ```
- Then ask Claude Code in the project to run `ravenseat setup --overwrite --settings`, and commit.
- Change scripts of your own that call `cq`. The old `_` lines in `queue.config.json` are harmless.

## 0.8.23 (2026-11-06)

### Added
- **`cq checks` and a Checks tab** with suggestions as cards, plus `dependencyFiles` and `identity.allow`.
### Changed
- **`gitSurface` warns in lite**, a forced push to an allowed branch asks, and doctor and setup are quieter.
### Fixed
- **The push guard reads more forms** (Monitor, quoted letters, brace lists), and `cq finding` and `takeover` handle
  edge cases.

## 0.8.22 (2026-11-05)

### Added
- **`cq wait` checks tracks every 5 minutes**, with `ROUND WITHOUT AGENT` and silent-track cards.
- **`cq guidance quiet`** and **`push.allowBranches`** for pull request flows.
### Changed
- **The merge guard has a floor** `protectedPaths` cannot remove, and `git push --tags` is denied.
### Fixed
- **A board answer wakes `cq wait`**, plus small doctor and push-check fixes.

## 0.8.21 (2026-11-05)

### Changed
- **`cq resume` frees the branch itself** for a clean PARTIAL continuation, with clearer messages.
### Fixed
- **Owner answers stay first in the brief**, and an unstarted base fix task is cancelled when the base goes green.

## 0.8.20 (2026-11-05)

### Added
- **`cq show <id>`.**
### Changed
- **The board's push line matches `cq push-check`**, and quoted heredoc text is not read as commands.
### Fixed
- **An expired orchestrator no longer looks alive**, and the board's counters agree.

## 0.8.19 (2026-11-05)

### Added
- **Answer a track's question** with `cq resume <id> --reason context --answer "<text>"`, and `cq edit --files`.
### Changed
- **`cq merge` stops on a PARTIAL delivery** unless you pass `--allow-partial`.
### Fixed
- **Detached worktrees are found**, `cq fill` says which tasks hold the slots, and texts are clearer.

## 0.8.18 (2026-11-04)

### Added
- **The first push is scanned for secrets**, `cleanup-worktree --abandon`, and a place on `GATE` lines.
### Changed
- **A migration from a task that does not own it stops the merge.**
### Fixed
- **A track's owner question reaches `receive`, `decide` and the board**, and output is no longer cut.

## 0.8.17 (2026-11-04)

### Fixed
- **`cq merge --resume` cleans up when the project path has another spelling** than git prints.

## 0.8.16 (2026-11-04)

### Added
- **`cq add --depends` in lite**, and a warning when a task owns a protected path.
### Fixed
- **`cq setup` reads the branch and the checks from the project**, merge stops reach the owner, a whole merge cleans up,
  and doctor and fill warn about a refused git identity.

## 0.8.15 (2026-11-04)

### Fixed
- **Track reports are written to `track-result.md`**, since subagents may not write `report.md` (still read).
- **`cq merge` refuses while the last receive's quick gates are red** (`--force-red-gate`, logged).

## 0.8.14 (2026-11-04)

### Added
- **`cq kickstart`**: one next step for your checks, `kickstart gates --apply` and `kickstart add`.
- **Known bugs can become gate tasks** from a `GATE` line or `cq gate` (`gates.fromKnownBugs`, `propose`).
### Fixed
- **`cq init` and `cq setup` stop outside git** in a plugin install.

## 0.8.13 (2026-11-04)

### Added
- **`NO CHECKS RAN`**, and a verification status per task (verified, audited or unverified).
### Changed
- **A project with no CI or no gates hears about it:** the push guard asks (`push.controlsWarning`), and K tasks get
  `reviewer-light`.

## 0.8.12 (2026-11-04)

### Added
- **`gitSurface`, `cq surface`, `cq unlock` and `cq attempt list|close`.**
### Changed
- **Checks run without tokens and cloud keys**, and git hooks and config are compared against a baseline.
### Fixed
- **Only the orchestrator writes gate evidence**, and a live lock holder is never taken over.
### After you update
- A check that reads a token from the environment fails until it gets the value another way.
- After installing husky or lefthook, or changing a git alias, run `cq surface accept --by owner`.

## 0.8.11 (2026-11-03)

### Fixed
- **`cq init` adds the data folder to `.gitignore`** on a Windows short path or a symlink, and two tests pass on Linux.

## 0.8.10 (2026-11-03)

### Added
- **CI for Ravenseat itself** on Linux and Windows with Node 20 and 22.

## 0.8.9 (2026-11-03)

### Fixed
- **Docs match the code on security.**

## 0.8.8 (2026-11-03)

### Changed
- **README cut to about half**, with new docs pages for what left it.

## 0.8.7 (2026-11-02)

### Changed
- **README: a chat-first Quick start.**

## 0.8.6 (2026-11-02)

### Changed
- **New board screenshots.**

## 0.8.5 (2026-11-02)

### Changed
- **README: four main points.**

## 0.8.4 (2026-11-02)

### Changed
- **`cq init` adds the queue data folder to `.gitignore`.**

## 0.8.3 (2026-11-02)

### Changed
- **README opens with autonomy.**

## 0.8.2 (2026-11-02)

### Changed
- **README: what Ravenseat checks against what needs a boundary outside it.**

## 0.8.1 (2026-11-02)

### Added
- **`cq merge` survives interruptions** (`cq merge <id> --resume`), `queue.json.prev`, and more secret rules.
### Changed
- **Queue agents are locked down**, and `protectedPaths` covers more.
### Fixed
- **A broken `queue.config.json` stops the CLI**, and the secret precheck scans every pushed commit.

## 0.8.0 (2026-11-02)

### Added
- **Measuring:** transcript metrics, event rows, quality figures and `cq cost` views.
- **Safety baseline:** doctor checks, a secret scan before a base push, guard tests and `cq setup --ci`.
- **Gate evidence bound to the sha**, a done lock with `acceptance` criteria, and a write guard hook.
- **Owner flow:** `cq wait`, `/cq:decide` with the Decisions tab, and a focus end that pauses and asks.
- **Reviews:** `/cq:review <area> [<lens>]`, decide or ask, and gates from incidents.
- **Base and CI:** CI watch after a push, a flaky rerun before freezing the base, and `cq conflicts`.
- **`cq ask <id>`** answers a question about an earlier track.
### Fixed
- **Review fixes:** incremental compaction counts, shell-free worktree cleanup and more doctor checks.

## 0.7.0 (2026-11-02)

### Changed
- **New name: Ravenseat**, with the logo on the board; the plugin is still `cq`.
### After you update
- Move an existing install: `/plugin marketplace remove claude-code-queue`, then
  `/plugin marketplace add vegardjorg/ravenseat` and `/plugin install cq@ravenseat`. Your queue data is not touched.

## 0.6.0 (2026-11-02)

### Added
- **Intake triage, a base gate** (`--force-red-base`, logged) **and a push threshold** (`cq push-check`).

## 0.5.0 (2026-11-02)

### Added
- **Owner questions with choices**, a done command (`done_when`) and a fix-round cap (`maxFixRounds`, 3).
- **Lite mode** (`"mode": "lite"`, `cq mode`), `cq doctor`, `cq finding` and a model per agent (`models`).
- **Cost:** cost per task, USD per merged change, calibrated estimates and `cq calibrate`.
- **Load-aware parallelism** (`loadGuard.adaptive`), plus gate and compaction rows and the `fixes` field.
### Changed
- **The code is split into modules**, with no behaviour change, and hooks run in exec form (needs `node` on PATH).
- **The load guard is on by default** (10 % free memory, off on macOS), and the 400k block in other chats is opt-in.
### Fixed
- **The bench load sampler counts processes on Windows.**

## 0.4.1 (2026-10-31)

### Added
- **`cq help` in groups**, `cq forecast`, opt-in auto-accept of proposals, and module switches (`features`).
- **Board: cancel, decline and edit** with Undo, and a first-run card.
### Changed
- **Off by default:** cloud, follow-up entries and the Legal, Launch and Documents surfaces.
- **Silent tracks and blocker reasons** (`limits.silentMin`, `cq block`), and the mascot hides without a password.

## 0.4.0 (2026-10-31)

### Added
- **Helper agents**, including custom ones approved by hash (`cq helpers add`), with measurement per helper.
- **`cq gates --precheck`**, a counter-evidence step in every reviewer, and an update banner on the board.
### Changed
- **The network and read guards cover reviewers and helper agents.**
### After you update
- Update the plugin, run `cq setup --settings` once, and restart the session (or run `/agents`) so the new reviewer
  agents are picked up.

## 0.3.0 (2026-10-30)

**Fixes and features ported back from the queue in the project cq was split out of.**

### Added
- **Status line**, a two-part handover note, and adopting running tracks (`cq resume`).
- **Migration blocks, a load guard, focus clean-up, follow-up entries and QA evidence.**
### Fixed
- **The board builds its lookups once**, so 3,000 tasks draw in about 0.15 s, and two small display fixes.
### Hardened
- **Merge, network and context guards** for tracks, and data, not instructions, in every agent file.
### After you update
- Update the plugin, then run `cq setup --settings` once to get the new hooks and the status line.

## 0.2.1 (2026-10-29)

### Fixed
- **The hook-path regex in `setup.mjs` works**, and every shipped script is syntax-checked in the tests.
