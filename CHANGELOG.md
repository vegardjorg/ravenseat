# Changelog

All notable changes to Ravenseat (called `cq` up to 0.8.23, and claude-code-queue before that). The version is in
`plugin/.claude-plugin/plugin.json` and `package.json`.

## Unreleased

### Added
- `ravenseat cost` Turns and tools counts whole Reads of saved tool outputs, and the read guard logs each with its size (measurement only).
- `ravenseat changelog flagged` lists the changelog lines merge held back for review, with the reason, and `changelog fold` or `changelog drop` settles each one before a release.
- suite-metric.mjs shows full-suite time per release with a budget check; merged, clean worktrees anywhere on disk are swept after a merge (at most every 30 minutes); a test keeps queue.json written compact.
- ravenseat's own commits stop with one clear line when commit signing needs a prompt, doctor shows the commit.gpgsign setting, and an optional commits.trailers setting adds trailers such as Signed-off-by to merge commits
- Clean up plans and Add to queue are documented (the verdicts, the buttons, proposed tasks); queue agents may run the read-only plan cleanup, and --owner-said keeps the owner's confirming chat line with an owner change.
- `scripts/precheck-guards.mjs` runs the hermeticEnv, renameGuard and noRawQueueSeed guards on the changed files in about 0.1 s without vitest, so precheck catches them before commit; the guard tests share its scans.
- the dialog-shape check, OWNER-FIRST/OWNER-ACK and the track-end gate now write a guard row to the time log (guard name and a rule word, never the command), so doctor and the board count them.
- the guard registry lists the 14 hooks (H-1..H-14) and 14 background checks (B-1..B-14) from the guard inventory, each with what it catches, when it can go, and the time-log rows it counts from.
- gate rows in the time log record the evidence lock wait (`lock_wait_sec`) and the gate layers that acted on the run (`layers`), and `ravenseat gates --health` prints a count per layer.
- `ravenseat sync` brings the base branch up to date when the remote moved, under the merge lock: a fast-forward, a merge after a clean trial merge, or a stop with the conflicting paths; never a rebase or force.
- `ravenseat doctor` row `permissions`: OK when Ravenseat's rules in .claude/settings.local.json match the Permission prompts switches, INFO before `setup --settings` wrote them, WARN per rule removed or changed by hand or still there while its switch is off
- the gate layers that act without a gate run (receive's deferral, merge's reuse of receive's or the tip's green run) write a gateLayer row to the time log, and `ravenseat gates --health` counts them per layer as acts outside a run.
- stall watch: `pulse-check --stale <min>` (read-only, exit 17 on a stale orchestrator pulse), `--tick` for an OS scheduled task (one alert per stale period, one `run --once` without auto-merge, nothing on a drained queue) and `--schedule` (prints the Task Scheduler and cron lines); `run --once` refuses with exit 18 while a live orchestrator pulsed within `--live-min` minutes and skips fill on a drained queue.
- `add` refuses an owned path that is a likely typo of a base-branch file (did you mean), takes a `new_files` field for files a task creates, and warns on shared files without depends_on, temporary paths in a mission and efficiency tasks without a measurement; `task-checks` runs the same checks over the open tasks.
- add warns when content_min is below a size floor from owned files and planned lines, and suggests a split at 7+ owned files; merge can record lines per content minute (SIZE-CAL-1).
- `ravenseat wiring <task> --apply` makes exact-text WIRE lines on the base branch with the orchestrator trailer and closes them; `--commit` closes a list of items on one commit; the merge guard says to apply WIRE on the base after the merge when orchestrator commits sit on a track branch.
- prepare-track prints a short start block under READY (roots, main-tree-only files, definition, one call, one test with the project's run command) and finds a moved `file:line name` reference again by name when unique.
- `add` lints acceptance criteria (rules AC1-AC6: vague word, no check in brackets, too many parts, bug fix without a red-first case, security work without a denial, visual work without states) in one warning line, and asks visual, security-touching or over-60-minute K tasks for criteria.
- `ravenseat status [--gates|--runs|--agents|--all] [--json]` shows running and queued gate runs (kind, test files, elapsed, slot or position, planned versus running test level), wait-mode runs with their next command, and where each active task waits, from the queue's own data.
- ravenseat add --rules prints the queue rules (mode, projects, required fields, size and value limits, batch rule) from the live config, and an add refusal carries the same block and says a batch was checked together with none written.
- docs/start-here.md, a short start page with Ravenseat in one minute, a setup checklist, the top 10 stuck points as symptom and fix, and bug reporting by link, with an opt-in gh submit only when the user asks.
- `ravenseat draft-result <id> --judgement <json file>` builds the whole track-result.md in one call from git, the gate runs and the track's judgement; a missing gate run stays TODO and a red one keeps status from DONE.
- `ravenseat gates --health` counts a red then green run on the same clean commit as rerun green, apart from flaky, and names the files of partly green file reruns.
- `ravenseat heavy --now -- npx vitest run <files>` runs a targeted test run (1 to 10 files) at once without a machine slot and prints the short result format with the real exit code; a flaky conflict-prediction test no longer depends on machine load.
- away mode files a merge stop that needs the owner as one morning decide item (lib/awayStops.js), and the loop moves on to work that needs no owner
- soft lock (locks.mode soft): two tasks owning the same ordinary file run at once with a SOFT LOCK note, while migrations, protected paths, hotspots and the locks.hard list still block; fill starts a task without an overlap first.

### Changed
- The gate evidence lock is held only while a run opens its window and records, so a short receive gate no longer waits for a long full run. A sealed write from another install means "no evidence, run again", never red.
- A fix round's read-first list starts with the files its findings name and leaves out the gate commands and files named only in the gate log tail; first-round lists are unchanged.
- Changelog entries folded at merge no longer carry task ids, and an entry that looks like behind-the-scenes work stays in `changelog.d/` for the release step instead of landing in CHANGELOG.md.
- a parked task no longer blocks other tasks on the files it owns; `continue` claims them again when they are free, or waits with the blocker named
- the marketplace entry fetches only plugin/ (git-subdir source), so the marketplace can be installed by URL; the install line in the docs follows
- The quota line in fill and capacity labels Claude's own reading as "measured, N min old", shows the 5-hour window when present, and sizes the queue's share with a constant calibrated from each fresh reading.
- the board, `ravenseat settings`, `settings advise` and the configuration docs list only the 46 core settings; the rest are internal and still work, doctor names the ones your file sets, and `ravenseat settings prune` removes them (diff first, `--yes` to write).
- seven more test files seed their start queue with seedQueue instead of hand-written queue JSON; the ratchet baseline is lowered to match.
- fewer hook processes per tool call: the push guard runs the dialog-shape and owner-first checks itself, owner-first starts only for agent calls, the context hook records the thinking level and the dialog alert records approval waits.
- 24 more lib test files seed their start queue with seedQueue instead of hand-written queue JSON; the raw-write ratchet baseline drops accordingly.
- 18 board.* display switches are no longer settings (their defaults always apply); `ravenseat board-setting` and the optional Blocked column are gone, and `ravenseat doctor` names a retired key still in queue.config.json in one INFO line (`settings prune --yes` removes it).
- 29 more lib tests (questionActions through writeWarn) seed their start queue with seedQueue; the raw-seed ratchet baseline is lowered to match.
- Batch merge reads queue.json and the gate evidence once per pulse, skips git diffs for tasks already ruled out, narrows the culprit search, reads the plan as JSON, and writes the auto batch lock and memory whole.
- review-item list prints one row per open finding with its allowed kinds, the close syntax once, and a --map/--round/--defer-all-L hint when two or more items fit.
- 14 plans, focus, links, add, shape, zones and compaction-focus settings are fixed at their defaults; a config that still sets one gets a doctor INFO line and `settings prune` removes it
- a backgrounded `--wait <id> --until-done` waits until a gates, receive or merge run ends and exits once with its result; the RUNNING line names it when the prompt cache lasts 1 h, the foreground 280 s cadence stays for a 5 min cache.
- Statistics chart cards have one "?" with the definition, advice and settings; the advice shows inline only when its threshold is crossed, empty charts show one line instead of axes, money axes say "$" and chart values use the board's tooltips.
- fix-round missions are about 40 % shorter (short protocol forms, a gate log tail without passing lines, each owner answer once), gate and QA evidence rules reach only the tasks that need them, and big files in the read-first list carry their size.
- pulse-check shows CONFLICTS, INSPECTION and STUCK lines in full once and on change, then one Unchanged line (--full shows all); --agent exits 0 on ACTION for a model's pulse prompt.
- a tunable tier of 32 internal settings (machine load, repo shape, quota week) that settings prune and doctor keep, settings --changed lists and settings advise may propose
- 25 CLI output lines and one-line flags are no longer settings (report.groupQuestions, client.canary, client.waitingLine, gates.brokenVerdict, gates.testCovers, gates.progress, gates.fixWithoutTestWarning, tidy.doctor, doctor.installCheck, issues.refsTrailer, doneCheck.tailLines, baseGate.tailLines, receiveChecks.fixRoundMaxLines, wait.blockSec, windows.hideConsoles, push.heldLine, push.nextStep, push.warnTasks, push.maxAgeHours, reviewItems.deltaClose, reviewItems.ownFiles, mergeDanger.show, loopHint.enabled, loopHint.repeats, loadGuard.labelOutside); their defaults always apply (a doneCheck.tailLines or baseGate.tailLines value below 40 is now ignored and 40 lines are kept; the batch age no longer makes a push batch ready, a push batch is LARGE from the larger of 50 and push.minTasks tasks, and receive's fix-round size check is fixed at 200 lines), a leftover key is ignored with one doctor INFO line, and the QUEUE_WAIT and RAVENSEAT_HIDE_WINDOWS env switches stay.
- the quick gate picks tests through the graph for queue.mjs, lib/queueLogic.js and cli/context.mjs instead of running the whole suite; npm run test:changed keeps them FULL.
- `merge --batch` holds the merge lock only for the fast-forward and done steps, so other merges are no longer held up while its staging gates and culprit search run; the base tip is checked again under the lock.
- the rescue pulse's stall offer (guard B-2) is folded into the stuck sweep (B-1), so a stall is reported once; the sweep now also names a delivery its receive has not finished and a gate slot holder with no progress, and `rescue.offer` is gone.
- with approvals.ask off, an owner answer call (resolve, decide --seen, plan, catalog with --by owner) that lacks --owner-said is now refused at once with the fix, instead of opening a dialog that waits for you.
- track prompts start with the static part of the shared protocol, the same bytes for every track of a class, and the read-first list is sorted into must read, relevant range and other reference.
- show refuses an unknown flag in one line (exit 2) and takes --filter <text> or --ids <a,b> to print only matching rows; every add refusal now carries the queue rules
- the reviewer answer budget follows the review's acceptance criteria and checklist points (1,500 to 3,000 characters), and a delta review prompt names the functions the fix round changed.
- 3 more one-line flags are no longer settings (ownerQuestions.format: `ravenseat decide` always uses the brief format; client.shapeLog: the API error shape log is gone; testRuns.log: the local test run log is always on, `RAVENSEAT_TEST_RUNS=off` still turns it off); `ravenseat doctor` names a leftover key in one INFO line.
- CLAUDE.queue.md points a session asked to submit a bug report to the opt-in gh procedure in start-here.md section 4.
- A test file a track adds directly under `__tests__/` (`*.test.ts`, `.js`, `.mjs`, fixed patterns, no setting) counts as owned at merge when the task owns a non-test file, so it gives no drift warning; never on the floor, protected paths and migrations still stop first, and a changed test file still drifts (OWN-2).
- file access questions move from add to receive and come only when the branch changes a protected file; a mission word that is no file gets a NOTE, and a small named text edit to CLAUDE.md, CLAUDE.queue.md or a docs/ Markdown file is granted by a fixed rule (GRANTED BY RULE).
- a green partial merge now sets the task done and adds <id>-REST in waiting with the unfinished rest, so dependents are released; merge.partialSplit off keeps the task in review as before.

### Fixed
- The owner-first hook no longer holds queue steps for queued task notifications, agent hand-backs, scheduled prompts or loop prompts (`pulse-check --until`), and a system message can no longer take a waiting owner message.
- The merge's user-work check ignores letter case only on Windows and macOS, so on Linux two paths that differ only in case no longer block a batch merge.
- A refused second receive no longer deletes the running receive's review package, and `receive --rerun-gates` always runs the gates anew and says when no new result came.
- `merge --batch` stops on staged or uncommitted work before any gate and before its fast-forward.
- A receive gate with an unknown test count or with e2e files no longer takes the fast lane, and cost reports skip a transcript that was only partly read.
- `ravenseat capacity` and fill show Claude's own 7-day percent and reset from the status line, fall back to a clearly marked estimate, and no longer assume every user resets on Tuesday.
- A delivered track frees its run slot while its receive gate runs; only a merge keeps one.
- A bonus edit no longer asks for a new triage or plan review, and a plan note that names a file path is kept.
- The board no longer lists files the grant decision allows as owner-needed, and shows each automatic file grant under "Decided for you" with its reason and an undo command.
- A task run in Codex or Antigravity (a client that reports no token use) shows its cost as "not measured" in set done, cost, cost --by-model, calibrate and info, is never stored as $0, and no longer pulls the class medians or the USD per merged change down.
- Merge reads gate history in order, so an older receive deferral no longer cancels the gate run after a newer time-out; batch merge reads deferrals only from the evidence store, and a deferred or timed-out receive keeps an open gate-red block open.
- The wait mode's hard cap counts gate time, not time queued for the gate slot, so a merge is no longer ended after a green gate; merge reuse counts non-Node manifests as an overlap; kickstart proposes a targeted Jest quick gate (`--changedSince {base}`).
- doctor, wait, the run supervisor and the lock-held message name the live lock holder even when a newer lock token cannot be read.
- the merge guard, receive and the write guard no longer count a parked task as a file owner.
- a task whose receive gate gave up waiting for a gate slot joins a batch merge again, read from ravenseat's own evidence store.
- the stuck sweep counts a live receive claim (a receive in another session waiting for the receive lane) as received, so it starts no second receive.
- merge stops a task delivered with `ravenseat deliver` until receive has recorded it ("receive first"); a received task with no reviewers chosen merges as before.
- setup of a vendored install now removes the hook entries HOOK-MERGE-1 retired (prompt-shape, effort, approval-wait and the owner-first `*` group), so they no longer run twice; your own hooks stay.
- a task the owner holds (pulse-check --hold) is no longer started by fill, start or cloud auto-send; show and the board mark it HELD, and edit --unhold or set clears the hold.
- Claude Code agent worktree locks no longer keep merged worktrees for ever: the merged task's own agent-locked worktree goes after the merge, cleanup-worktree --all takes --unlock-agent-locked, and a detached sweep runs at most every 6 h (never a manual lock, an active task's agent or a transcript newer than 3 h)
- an apply batch stays undoable as one group: its entries also go to a group file, so undo takes the whole batch while queue.json keeps a short changelog, undo works across other writers' entries or names the conflict before any change, and apply says per operation what undo covers (Applied / Failed / Not run, Undo available / Manual reversal).
- a track that ends with no commits and only registered owner questions now waits on the owner instead of standing as running, and pulse-check names running tasks whose attempts all ended with nothing to receive.
- the evidence lock has a waiting line (a merge's gate first, then by arrival), pulse-check's GATE QUEUE line names its waiters and holder, and a merge's gate prints a heartbeat while it waits.
- the test pick no longer takes a folder name in a path.join/resolve call (scripts/orchestrator/queue.mjs) as the orchestrator command, so a change under cli/ picks about 40 fewer tests.
- a mission file in a queue data folder outside the project (QUEUE_DIR, a temp copy) is read again by batch pack, the prompt build, add and cloud-package; the mission path name, link and containment rules still apply there.
- after a compaction the stop or drain state, active tasks, next decision and owner messages always fit; rules, questions, handover and queue view have their own caps, and other sessions keep their reminder state.
- an away loop started with `pulse-check --until HH:MM` now ends once that time has passed, and `ravenseat undo` says plainly when the merge lock has no holder and how to clear it.
- a plan review ask that names no file goes back to the triage helper for clarification instead of counting as ok (after 2 rounds it becomes one owner question), the file reference is read from a FILES line first, and a triage with a PLANREVIEW part gets an answer budget sized to its rows (1,600 characters, 2,000 with a zone) instead of 800.
- fill's quota notice no longer caps or says "at most N tracks last until the reset" when the pace lasts past the reset; batch pack --auto skips ids whose mission file exists; gate and review code joins the owned-files hard list, a "do not touch" path is read as a whole token, an owner answer's file add no longer shows as AUTO-GRANTED, and edit --json no longer writes an approval record.
- a GATE line that only reports a GREEN gate or a gate timeout no longer becomes a gate proposal at receive; a conflict in a ratchet baseline file (*.baseline.json) is merged by value, keeping both tightenings and never loosening.
- the F-216 todo guard test no longer throws while the gap is open, so CI no longer names its "removals: []" line as the cause of a red npm test; a new guard test keeps every todo case in tests/guards quiet in TAP.
- a CI job's failure signature no longer picks a passing test line with gh's caret colors, a red precheck check names its first error line, and guard tests stop new wall-clock bounds and BELOW_NORMAL waits in tests (INSP-32..35).
- pulse-check no longer says SILENT while a review task with no agent holds the files every waiting task needs: a JAMMED item names the holder and its next command (and the root dependency when many tasks wait only on dependencies).
- a files grant (edit --files/--add-files) no longer voids a triage verdict, and merge no longer stops on a HIGH whose review items of that round are all closed (no items still stops).
- a task in review with no agent holds only the files its branch changes vs the base (a merged partial with nothing left holds none), so a wide owned_files no longer blocks other tasks; show and fill name it with a SHRUNK line.
- pulse-check also reports a partial jam: free slots that stay empty because an idle review task blocks the waiting work through its files or as a dependency.
- one source for which files a task holds (effectiveClaims): add-files, auto-grant, the write guard and receive now treat a parked, idle partial or shrunk task like fill does; a merged task whose branch is gone holds none; resume checks claims under the queue lock.
- a review task that waits on the owner (a question, a merge hold, an away-mode stop) no longer keeps waiting tasks from starting: the pulse parks it and releases its files, and continues it once answered; an idle merged partial also releases with only deferred LOWs, open wiring or an owner question left, and a crashed running attempt no longer holds the full claim forever.

### Hardened
- merge requires the review to cover the current tip and review round; a commit after the review stops solo and batch merge as "review stale", a late reviewer of an earlier round no longer counts, and the receive after a stale review reviews only the new commits.
- the time-budget merge, queue lock and evidence-lock tests wait on conditions instead of wall-clock bounds, so a loaded machine no longer turns them red.
- a guard test stops a process from recognising its own run by its parent pid, which an extra shell or guard process in between breaks.
- with approvals.ask off and permissions.queueWork on, merge --force*/--allow-*, --by owner and --i-understand on a queue work command still ask, so the managed allow rules never pass an override without a question.
- six safety guards (agent push block, control file and state file write guards, control file fingerprint, merge guard, private file stop at push and merge) stay on when queue.config.json sets them off; their settings rows are read only, `settings set` refuses them and doctor names such keys in one INFO line.
- Antigravity adapter: the bridge trusts a policy only by real path, as a policy host outside fixtures and worktrees; all 14 roles pass the hook check; GEMINI.md and .gemini/ are protected at merge; shell-line gaps in the hook guard closed.
- six recent bug classes are lint rules now (tmp renames, unbounded network children, import side effects, quoted git paths, bare pid checks, the hand-built Claude folder), the slow scan tests they replace are gone, and the remaining fail-open and archive-blind sites are fixed.
- mission paths are read through one shared rule for the board, the CLI and the cost guard hook (inside the project, no links, no hidden, env or secret names, only .md, .txt, .json); a refused path stays plain text.
- track, reviewer and triage agents get the allowed shell shapes at start, and a command-substitution deny names the allowed commit form.
- the precheck locks the number of E2E test files (e2eFiles.baseline.json): a new one replaces an old one or raises max with a reason, a deletion lowers max.
- the pure speed caps in the secret scan, review signal and gate temp tests count the test thread's CPU time instead of wall time, so a busy machine no longer turns them red.
- with approvals.ask off, decide --apply, --apply-recommended and plan --set-by owner ask under the queueRead allow rules, and a resolve, decide --seen, plan or catalog owner call passes without a second dialog only when its --owner-said line is the owner's latest chat message word for word, once per message (never for decide's bulk calls or an away mode ask-<n> line); the session's writes to its transcript folder and the spent record ask, and so does a shell write whose target the guard cannot read.
- the Codex adapter refuses any shell line that names apply_patch except the plain apply_patch heredoc (read by its paths), a grep, rg, git grep, findstr or Select-String pattern, and a lone git commit message; it checks the hook payload before the policy lookup, never trusts test fixtures as a policy, fails closed on EPIPE, refuses UNC hook paths, survives repeated error events and missing cached tokens, and gives read-only Codex tracks a checklist without commit or gates steps.
- a repeated --by with owner in any place now asks; the after-compact text keeps the drain resume hint and the away rule whole, caps the queue view, and forgets unbound quiet records.

## 0.27.0 (2026-12-13)

**A merge tests the merged result once before the base moves, small receive gates get a fast lane, and tracks write their changelog entry as a fragment that merge folds in.**

### Added
- The red gate digest starts with a KIND line, and a full test run writes a live failure log.
- A soft checkpoint for long tracks (`trackContext.softK`, `trackContext.softTurns`, off by default) gives one reminder to commit and hand over before the slow tail.

### Changed
- Merge tests the merged result once in a staging copy before the base moves, and green needs that run's own evidence; the separate tip run is gone.
- A run slot counts only work that runs: a review task whose reviewers answered is set aside, a `merge --batch` holds one slot, and a hung receive or merge run is shown and blocked.
- Small receive gates take a fast lane with gate slots of their own (they still wait while a same-project run holds the evidence lock); receive shows run time apart from the waits, and pulse-check counts receives that wait.
- `merge --batch` of quick-class tracks runs the quick gate set when CI proves the push, and the culprit search uses the same set.
- Merge honours a quick gate receive deferred on the same tip and gate setup; the base stays unverified until the pre-push gate.
- Tracks write `changelog.d/<id>.md`, and merge folds the task's own fragment into CHANGELOG.md, so no task owns CHANGELOG.md.

### Fixed
- A full run that is red only on Vitest worker RPC timeouts runs once more instead of going red.
- A fast-lane gate that reaches its cap runs again in the normal lane instead of ending as a timeout; its budget ceilings follow the lane cap, and a shorter `--timeout-sec` ends as a timeout instead of a rerun.
- `npx vitest run` works in a track worktree started from a lower-case drive letter.
- `merge --batch` folds each task's changelog fragment, a failed fold rolls back cleanly, and the culprit search no longer passes a broken base.
- A merge stops before anything is touched when the main checkout has staged changes or uncommitted work in a file the merge changes.
- A running `merge --batch` holds exactly one run slot, a solo merge behind it waits, and tasks the owner holds are not named in HUNG lines.

### Hardened
- Merge reads a receive gate deferral only from Ravenseat's evidence store, and the changelog fold takes only the task's own fragment from the tip and refuses symlinks.

### After you update
- Tracks write their changelog entry as `changelog.d/<id>.md`; `add` drops CHANGELOG.md from a task's owned files, and `ravenseat merge` folds the fragment in.

## 0.26.1 (2026-12-13)

**A clean merge reuses the tip's green gate when nothing it touches moved on the base, and a task can depend on a task in another repo's queue.**

### Changed
- A clean merge whose track files did not change on the base (and no manifest, lockfile or tool config changed there) reuses the tip's green gate, unless the last base check was red or unverified; merge also uses the track's class gate list, as receive does.
- `gates.raisePaths` names the paths that raise a track to the D+ gate when `protectedPaths` covers most of the code; the merge guard still reads `protectedPaths`.
- `depends_on` can name a task in another repo's queue (`repo:id`, the new `repos` setting), read only.

## 0.26.0 (2026-12-12)

**The plugin install is about 36 % smaller (19.3 MB to 12.3 MB), merges and the gate queue are sturdier, and a red base stays red until it is fixed. The push and agent guards are tighter, and the context restored after a compaction fits Claude Code's limit, for tracks too.**

### Added
- After a compaction the orchestrator gets the shell and git rules, a snapshot taken just before it (git status, active runs, last commits) and the owner's last 5 messages verbatim and redacted; a queue track gets its task, files, acceptance, git status and last commits.
- Every track mission ends with an 8-line checklist (owned files, what not to change, the acceptance criteria and the verify command), and a track that writes source before reading its must-read files gets one soft "Read <file> before you change source." line, never a deny.
- A clear request in the owner's own words (add to the queue, next wave, what waits on me, review X for security, open the board; English and Norwegian) gets one line naming the matching skill, once per skill per session, never in quiet guidance.
- Fold at add, at fill and at fix rounds (`fold.auto`, off by default): close fits fold in as parts, weaker fits are a suggestion, and `ravenseat fold --suggest` shows candidates without changing anything.
- A handover can carry "Ruled out" lines that the next round sees, and `ravenseat relay <id> "<line>" --by owner` carries an owner decision to a running track as the owner's word.
- `ravenseat wait --pulse`: a background wait that wakes the orchestrator only when the pulse finds work, so a timed pulse prompt is no longer needed.
- `ravenseat gates --in <id>` runs the gates in that task's worktree from any folder, and `ravenseat test <id> <files>` runs `tests.runFiles` on named test files there in a heavy slot.
- A quick gate's time limit follows its pick (pick size x the p90 seconds per file, or the full-suite budget), capped by `gates.budgetCeilingSec` (5400 s) and said in one GATE BUDGET line (`gates.dynamicBudget`).
- `gateQueue.priority` (`classes`, `merge-first`, `fifo`): merge-first serves merges, base gates and receives before track runs; a merge gate whose slot wait ran out is NOT RUN, never a fix round.
- Flaky-test quarantine (`gates.quarantine`, off by default): a gate red only in owner-listed test files, each with a reason and an expiry, ends green with a note.
- `merge --batch --plan` weighs a batch against solo quick gates and prints one BATCH or SOLO verdict; the pulse can merge ready tasks itself above `merge.autoBatch` (off by default).
- `merge.autoAgreed` (default on): a PARTIAL delivery of agreed work merges its finished part and stays in review, a track may add its own test files and the files its mission names, and decides its small technical questions; push still needs the owner.
- `ravenseat setup --settings` writes the rules of the Permission prompts switches into `.claude/settings.local.json` (`--adopt-permissions` offers old hand rules), and `settings set permissions.*` syncs them in the same call; turning a switch on from the session asks you.
- add and start check a mission's "Owned files:" statement against owned_files (`planChecks.ownershipProse`: `warn`, refuse or off).
- kickstart and the checks scan read workspace layouts (pnpm, npm, yarn, Nx, Turborepo), `sharedLinks` accepts `*` paths such as `packages/*/node_modules`, and doctor gives a pnpm worktree tip.
- `ravenseat audit init|next|record|resume|diff|report|sarif`: a resumable audit over the whole repo with a versioned security checklist (8 sections, CWE and ASVS per item), driven end to end by `/ravenseat:review audit <area|all>`; Cloudflare wording credited in NOTICE.
- Board: cards slide to their new place when the queue changes, with a Board animations switch in Chat and board (reduced motion always wins).

### Changed
- `/decide` applies a whole round of answers in one call (`ravenseat decide --apply <file> --by owner`), so the owner gets one permission dialog per round.
- The ask, triage, researcher, reviewer-light, reviewer-docs and reviewer-gap agents run on Sonnet; tracks and the judging reviewers stay on Opus, and `models` in queue.config.json overrides either.
- `approvals.ask` is off by default: the main session's overrides and control file writes no longer open a dialog unless you turn it on; queue agents stay denied, and GitHub writes and owner-mode pushes still ask.
- The receipt line forced before the first tool call after each owner message is off by default (`ownerQuestions.ack true` turns it on).
- The main session's plain push of another branch asks instead of being denied (`push.otherBranches`, default `ask`), and `git push --tags` asks under `push.tagAsk`, now on by default; force pushes, base deletes and every agent push stay denied.
- The agent guards apply by default to the queue's own agents only (track, track-d, reviewers, triage, ask, researcher); `agentGuard.enabled true` guards every subagent again.
- Every track class, D and D+ included, delivers after its precheck, done command and targeted tests; receive runs the quick gate, which can follow the track's risk class (`gates.byClass`, default off).
- The `N waiting on you` line comes only when the set of open owner questions changed (`ownerQuestions.reminder full` keeps it every round).
- Setup no longer copies the plugin docs into the project, only the mission template; an old copy is left alone.
- A quick gate run through a wrapper script that declares its file flag (`// gate-file-rerun: --files`) reruns only its red test files through the wrapper.
- `ravenseat heavy` prints a short form of the output (failing tests, errors, one summary line with the log path); `--verbose` prints it all.
- The compaction focus sends session state (branch, failing tests, worktrees) to the handover note, never into memory, and the pulse reads the time log and transcripts faster.
- The push guard lets a track on a batch branch add files for the started tasks of that batch, never for a proposed or waiting task.
- The parallel-wave skill is a short core with references read on need, and the FAQ says how to keep the machine awake during a night run.

### Fixed
- `receive` and `merge` with and without `--scratchpad` attach to one run instead of starting a second; calls that differ in another argument get their own run, and the stuck sweep starts at most one receive per sweep.
- Finished wait-mode runs are kept 12 hours instead of 3 days, and a process register row from before the last boot is cleared even when its pid was reused.
- Atomic writes use a unique tmp name removed on failure, so parallel writers on Windows no longer leave `*.json.*.tmp` files; a refused rename is retried for about 3 s.
- A red `--quick` gate names every failing test file (or "not known") and reruns only those (at most `gates.flakyRerunMaxFiles`), never a heavy command whole; a cheap one such as a linter keeps its one flaky rerun.
- The gate queue weighs the longest of the last 8 complete runs, a red gate's error line is never a passing check-mark line, and a `node --test` todo header no longer hides the real failure.
- A stalled gate step is unverified in receive, merge and merge --batch (exit 3), and a silent step that keeps using CPU is no longer stopped as STALLED.
- A gate slot wait never counts against the run's time budget with any `gateQueue.priority`, its kill cap counts up to three waits, and a wait ending at the budget names that budget.
- A red base whose fix task is done is checked again at the next merge; its fix task starts through the night pause, the daily budget and wind-down, and `fill` in wind-down starts it too.
- An owner-question block from a fix cap, a plateau or a broken gate closes when its question is answered, and pulse-check stops saying RESUME once a receive ran after the answer.
- The context added after a compaction stays under Claude Code's 10,000-character limit (the queue view is trimmed first), and two compactions at once no longer lose a snapshot.
- A subagent track that compacts no longer overwrites the orchestrator's snapshot, and the read-first reminder no longer fires on every track for `context-pack.md`.
- A fix round's closing checklist keeps the base task's owned files, acceptance and done command, and names the test command from `tests.runFiles`.
- `ravenseat heavy` refuses a program path that does not exist (exit 127, no slot taken), and a command the shell could not start never ends green.
- The board finds a board of this queue on every port it tries (ending at 65535 with a message), takes the next free port when `board.port` is held, and polls and redraws less.
- "Seen" on a stuck decision card is recorded (`decide --seen <id> --by owner`) until its facts change, and `decide --apply-recommended --ids all` marks Seen cards instead of refusing them.
- The board's requeue changes nothing when the task is no longer running, and a board answer sent while leaving the page is sent again on the next load.
- `guidance: quiet` hides every advice and status INFO row in doctor, keeping FAIL, WARN problems and the safety rows.
- A new config gets the lite defaults and macOS keeps its load guard default; setup starts with the folder name, no sample area, accepts `--root .ravenseat` and expands monorepo `packages/*`.
- The test count reads dotnet test, Maven, PHPUnit and Gradle output, and kickstart and setup find the gates of Go, Rust and .NET projects.
- The Antigravity hook plan takes `C:\` paths when a Windows plan is built on Linux or macOS.
- The dialog guard lets `$(`, backticks and `<<` inside single quotes through, and the main-session shell rule lets a redirect into the session scratchpad through.
- A lost dequeue event holds queue steps for at most 10 min (was 60), the owner-first hook no longer drops a second queued owner message, and finds the queue from a linked worktree.
- The push guard exits only after its answer is written, so Windows no longer cuts a decision off; the receipt line fails open when the temp folder cannot be written.
- The dialog alert runs only in a session that runs the queue, watches main-session guard asks, and its waiter lives at most 2 h; `rescue off` ends only the rescue loop.

### Hardened
- A new hook holds back queue steps and track, reviewer and triage agent starts while an owner message has no answer in the main session; `RAVENSEAT_OWNER_FIRST=off` turns it off.
- A task in review with live work holds its run slot until merged (`limits.reviewTakesSlot`); a task that only waits (on the owner, a block or its merge turn) does not.
- `merge --batch` applies the solo merge's guards to each task, and a task any of them refuses is merged alone.
- AGENTS.md, `.agents/`, `.cursor/`, `.codex/` and `.github/copilot-instructions.md` are protected paths by default.
- A quick gate's time limit is sized only from runs Ravenseat measured itself, and queue agents cannot write that history.
- `git push --tags` with refspecs and a mixed push of the base and another branch get every check of their parts, and the dialog names what is pushed.
- The user's own subagents get the main session's rules, and the gh-write ask also catches a GitHub write at the start of a `$( )` or backtick body.
- Every PreToolUse hook exits at once outside a Ravenseat project or before its queue.json exists, so a broken install cannot block calls in other projects; privatePaths `read: false` stays closed.
- Doctor finds PermissionRequest hooks in user and managed settings that could answer Ravenseat's questions, and the permission rule generator refuses a command that starts with `VAR=val`.

### After you update
- `approvals.ask` is now off: overrides and control file writes in the main session no longer open a dialog. Run `ravenseat settings set approvals.ask on` to get them back.
- The agent guards now cover only the queue's own agents; set `agentGuard.enabled true` to guard every subagent again.
- A main-session push of another branch now asks (`push.otherBranches ask`), and `git push --tags` asks (`push.tagAsk` on).
- The receipt line is off (`ownerQuestions.ack true` turns it on), and the owner-first hook is on (`RAVENSEAT_OWNER_FIRST=off` turns it off).
- `merge.autoAgreed` is on: a PARTIAL of agreed work merges its finished part. AGENTS.md and the other agent instruction paths now stop at the merge guard unless a task owns them.

## 0.25.0 (2026-12-10)

**Away mode turns the main session's guard questions into queued owner questions, `merge --batch` merges many tasks behind one gate, and a gate step that stalls is stopped instead of hanging.**

### Added
- Away mode: a guard ask in the main session becomes a deny plus a queued owner question (`ask-<n>`), and `away apply` runs only the exact lines the owner approved.
- A desktop alert when a permission prompt has waited past `notify.afterMin`, once per wait.
- `ravenseat merge --batch` packs review-ready tasks onto one chain, gates it once and fast-forwards the base.
- `ravenseat update check` looks for a new plugin version now, and the pulse names a new version once with the steps.
- `ravenseat add` and `edit --files` expand a glob in owned_files to the exact tracked paths and refuse a glob that matches none.
- A rescue pulse: when the queue looks stalled, pulse-check offers `ravenseat rescue on` once per stall; `rescue on|off|status` prints the `/loop` line and CronCreate prompt and starts nothing.
- Next and start hold new tracks under a free-disk floor (`loadGuard.minFreeDiskGb`, default 5 GB), heavy runs get their own TEMP folder, and doctor shows free disk.

### Changed
- Owned files: `add` warns about a task with no owned_files with a ready `--files` suggestion, a track adds free files after start with `edit <id> --add-files`, and receive prints one owner command for unowned protected paths.

### Fixed
- `pulse-check` says a finished wait-mode run once, and a track waiting in the gate queue is WAITING, not GONE.
- A red full run keeps its failing test files when npm prints its update notice after the vitest summary.
- A receive gate that runs out of time is a timeout, not a red that starts a fix round, and receive gates run one at a time.
- A main-session guard prompt is no longer booked as a wait on every running agent.

### Hardened
- The push guard treats an abbreviated `--upload-pack`, `--receive-pack` or `--exec`, also after a bare `--`, as a program option.
- A gate step with no output for `gates.noProgressMin` minutes (10 by default, 0 = off) is stopped as STALLED, not completed and not red, and its gate slot is freed.

### After you update
- New tracks wait while the worktree drive has under 5 GB free (`loadGuard.minFreeDiskGb`, 0 = off).
- A gate step silent for 10 minutes is stopped as STALLED (`gates.noProgressMin`, 0 = off).

## 0.24.0 (2026-12-09)

**The main session's permission prompts are counted, plans get a tolerance check, `ravenseat guards prove` shows whether a guard catches its bug, and a stuck sweep fixes the safe cases by itself.**

### Added
- The main session's permission prompts are counted (tool, first command word, permission mode, time; never arguments, paths or prompt text), and `ravenseat stats prompts` shows them per hour of main-session work.
- Settings has a Permission prompts category: `permissions.enabled` and six group switches (`queueRead`, `queueWork`, `gitLocal`, `folders`, `checkpoints`, `tests`), saved in queue.json, all on but `tests`; `checkpoints` off counts as a weakened guard.
- Plan tolerance: a plan that reaches `plans.tolerance` (default 1.5) x its size in tracks, or x the median cost of done plans of its size, asks the owner once `TOL-<plan>`; its unstarted tasks wait on the answer.
- `ravenseat guards prove <G-n>` breaks a gate guard's code on purpose in a throwaway copy of HEAD and records CATCHES, PARTIAL or BLIND; a BLIND guard gets a Checks card.
- Statistics has an Efficiency block and `ravenseat cost` its Efficiency lines: cost per accepted task, first pass, lead time, orchestration overhead, owner interventions, reviewer hit rate and the build/review/fix split.
- `ravenseat settings advise` and `/ravenseat:tune` suggest settings from the machine and project, one at a time with a recommendation.
- Stuck sweep: pulse-check finds what hangs and fixes the safe cases once each (receive a waiting delivery, rerun an unverified base gate, resume a silent track and more); every fix is logged and has a `stuck.<state>` switch.
- Each task records the rules that produced it (plugin version, mission template and agent file blob ids, model) at receive and set done; no prompt text.
- `ravenseat doctor` names a missing status line in one INFO row with the exact setting, and shows which MCP servers add instructions to every agent turn and about how large they are (`mcp-instructions`).

### Changed
- A FLAKY test file line says "(changed by this track)" when the file is in the track's own diff, and that a fix round should look at it.
- The mission template asks for one `Not run: <check> (<reason>)` line per check a track could not run, and the rule inventory in orchestration.md says what each rule prevents and when it can go.

### Fixed
- Reviewer agents and agents with a lowercase task id get their task's cost again, and a helper is never linked to a task by a later message.
- Gate locks: a run never holds a machine gate slot while it waits for its project's evidence lock, a live holder is never taken over, and a short targeted `ravenseat heavy` test run gets a fast lane.
- Every child a merge, receive or `machine --measure` step starts has a time cap: a migration push that hangs stops at `migrations.pushTimeoutSec` (300 s) with a resumable merge.

### Hardened
- `ravenseat limit` refuses `maxConcurrent`, `maxDPlus`, `maxPerDomain` or `maxReview` below what is in use now, with the numbers and the confirm command (`--below-use`).

## 0.23.3 (2026-12-08)

**No user-visible changes: this release only tuned Ravenseat's own test runs.**

## 0.23.2 (2026-12-08)

**Tracks can use Code Mode.**

### Changed
- Track agents (track, track-d) list the Code Mode tools `REPL` and `Poll`; reviewers stay read-only (GitHub #7).

## 0.23.1 (2026-12-08)

**A usage limit can pause only the account that hit it.**

### Added
- `usageLimit.scope: "account"`: a launcher names the account a track runs on, and that account's usage limit pauses only it; the default `queue` keeps the old rule (GitHub #5).

## 0.23.0 (2026-12-08)

**Hooks for running Ravenseat headless (per-task model and effort, `merge_waiting_on`, versioned time-log rows, merge hooks, `tracks.launch` and `run --once`), and fixes for GitHub issues #5 to #10.**

### Added
- `ravenseat run --once`: one unattended tick (receive, optional `--auto-merge`, fill) with a tick lock and exit codes 0, 3, 14 and 1 for an outside scheduler.
- `tracks.launch`: start tracks through an argv-only command, with rollback to waiting when the launch fails; `--auto-merge` is refused while it is on.
- `merge.hooks` (`preGate`, `postGate`, `postPush`): argv-only commands at named merge steps; exit 2 holds the merge with one owner question, and push-check is BLOCKED while a hold is open.
- `merge_waiting_on`: a task can build and be reviewed while its merge waits on named owner questions.
- Per-task `model` and `effort`, with `models.byClass` and `models.effortByClass` defaults, and time-log rows carry `schema_v: 1`, documented in `docs/events.md`.
- `cloud.send: "auto"` (off by default, a weakened guard): fill can send cloud-suitable K and U tasks to a cloud session, and falls back to local only on a clean refusal (GitHub #8).
- `ravenseat cloud collect <id> --force` collects a pushed cloud branch that has no CLOUD-DONE marker (GitHub #9).

### Fixed
- A usage limit hit by a standalone `claude -p` session on another profile no longer pauses the queue (GitHub #5).
- No more "Waits on your approval" cards for finished agents or when the main session itself is prompting (GitHub #6).
- Cloud routines handle two-message delivery and Conventional Commit prefixes on the CLOUD-DONE marker (GitHub #9).
- A normal red-gate fix loop no longer raises a "Refused or failing tools" card (GitHub #10).
- `ravenseat doctor` warns when `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1` sits in the project settings while Code Mode is off (GitHub #7).

## 0.22.2 (2026-12-08)

**One gate run per delivery (tracks run targeted tests, receive runs the quick gate, merge reuses receive's green run), gates that never hang on a nested run, and Claude's folder found under `CLAUDE_CONFIG_DIR` (GitHub #6). The memory limit defaults to 15 %, and nothing is throttled that you did not turn on.**

### Added
- Turns and tools in `ravenseat cost` shows the context each agent type starts with (first turn's input, median and max); display only.
- A LOAD line names the top 5 processes by memory (name, MB, pid); it stops and closes nothing (`loadGuard.topProcesses`, on).
- push-check prints one `Next:` line: what to run when only a full gate is missing, and that the owner's word "push" overrides the batch size (`push.nextStep`, on).
- A red `ravenseat gates --full` run reruns only its failing test files once on the same commit: green then is flaky-green with the files named, red again names every red file (`gates.flakyRerunFiles`, on; at most `gates.flakyRerunMaxFiles`, 10).
- `ravenseat tidy --worktree <path> [--execute]` removes one named merged worktree and its merged branch now, without the age rule.
- The board has a "Next step" bar on every tab but Decisions: the decision that waits on you, else the queue's next task, else with `board.nextStepHints` (off) a hint (GitHub #3).
- The checks scan sees Oxlint as a linter and Oxfmt as a formatter (Oxfmt marked beta).
- A gate command can hold `<flag> {base}` (`npx vitest run --changed {base} --passWithNoTests`), filled with the base commit in a quick or delta run (`gates.targeted`, on); `ravenseat kickstart gates` proposes it for a plain vitest `test` script and says whether the fast push proof works.
- push-check and the push guard can take a green CI run on exactly the tip as the full gate (`push.ciProof`, off; `push.ciProofWorkflows`); turning it on needs `--i-understand`.
- A task can name its client (`"client": "codex"`); the orchestrator starts only its own client's tasks and prints `WAITING FOR CLIENT` with the command for the others (`client.waitingLine`, on).
- `ravenseat pick <id>` on a Codex task prints the exact `codex exec` command for bash or PowerShell, read-only sandbox, the worktree as `--cd`; delivery is the usual deliver and receive.
- Settings on the board has a "Find a setting" box that searches every tab and the board's own sections in plain words, and each row shows one short line with a "?" for the rest.

### Changed
- The Settings tabs are named by goal (Cost and speed, Checks, Safety, Agents and review, Git and push, Chat and board), with plainer titles and choice words; keys, values and defaults are unchanged.
- One gate run per delivery: K and U tracks run the precheck and targeted tests and report `gates=TARGETED`; receive's quick gate is the single run.
- `ravenseat merge` reuses receive's green quick gate run when the branch already holds the base tip, and tests only the base's changes when the base moved.
- A gate run stopped only by its time budget is unverified, not red: merge goes on and the base is not frozen.
- The memory limit's default `loadGuard.allSlotsFreeMemoryPct` is 15 % (was 40 %, still off on macOS), and a round a ceiling holds back prints the command that changes it.
- `testChanged.adaptLoad` is off by default, and `testChanged.workers` and `testChanged.testTimeoutSec` set fixed values.
- A fix round writes its common protocol to `queue-common-<client>.md`, so a Codex round and a Claude round never share one file.
- The orchestrator keeps one shell command per call with no `cd` and uses Write, Edit, Read and `ravenseat` itself instead of `node -e` or hand merges; the FAQ names auto mode and `/fewer-permission-prompts`.

### Fixed
- Gate waits can no longer hang the machine: a slot or evidence-lock wait counts against the run's budget and ends at `gateQueue.maxWaitMin` as NOT COMPLETED, and a nested gate run never waits for its parent.
- The evidence lock token resolves the nearest folder that exists, so a parent gate run and its nested run agree (Windows 8.3 short temp paths, junctions).
- Setup and doctor recognize a local copy run from its directory marketplace (`<project>/.ravenseat/plugin` installed with `--scope local`).
- The shell reader lists a command two of its readings see at the same place once (`cat > a.md <<'EOF'`).
- `git push origin <tag>` from the main session asks, saying it is a tag, when the tag's commit is already on the remote base; other tag pushes and every agent tag push stay denied (`push.tagAsk`, off).
- `ravenseat cloud send` warns about bidi or zero-width characters in a mission, as cloud-package does.
- A green CI watch (`push-check --watch-ci`) after a rerun clears the red base it set for that commit and cancels its waiting `CI-<sha7>` task.
- `ravenseat heavy` refuses a command line too long for Windows (cmd.exe 8191) with the fix, and runs plain `node ...` argv without a shell.
- With `CLAUDE_CONFIG_DIR` set, Ravenseat finds Claude's folder there (transcripts, review count, user settings) (GitHub #6).
- The orchestration guide names `review-item <id> <item> --done "<what>"` for a fix outside git.

### Hardened
- The push guard reads push-check's verdict for the tip: BLOCKED or an unreadable verdict asks the main session with the reason and denies any agent; denied in `dontAsk` and `bypassPermissions` (`push.verdictAsk`, on).
- The CI proof reads up to 200 runs of the tip and gives no proof when exactly 200 come back, and a pull_request run no longer proves the tip; only a green push run counts.
- In a clean copy the file rerun of a red full run reads HEAD and tracked changes in the copy itself, and an archive copy (no git) never turns red into flaky-green.

### After you update
- K and U tracks report `gates=TARGETED`, and receive's quick gate is the one gate run per delivery.
- The memory limit is now 15 % (`loadGuard.allSlotsFreeMemoryPct`, was 40 %), and `testChanged.adaptLoad` is off.
- A push of a tip that push-check calls BLOCKED now asks in the main session (`push.verdictAsk`).

## 0.22.1 (2026-12-05)

**Claude asks before every GitHub write from the main session and Ravenseat never asks Claude to post upstream (GitHub #4), the canary knows Claude Code 2.1.332 to 2.1.337, and the status line can hide the session cost (GitHub #2). Every owner question carries context and a recommendation, and a docs-only change can reuse a green full run.**

### Added
- A change that is only root docs (README, CHANGELOG, INSTALL, ARCHITECTURE, CONTRIBUTING) since a green full gate run is accepted for push without a delta run; a red full run is never reused this way (`gates.deltaProof`, on).
- Delta proof before push: when only tests and docs changed since a green full gate, `ravenseat gates --delta` runs the changed tests on the tip and push-check and the push guard accept it; config, lock and setup files need `--full` (`gates.deltaProof`, on).
- `ravenseat gates --full` says the median time of the last green full runs, and a gate command over a minute prints a "still running, N min" line (`gates.progress`, on).
- The status line can hide the session cost: `statusline.mjs --no-cost` or `QUEUE_STATUSLINE_COST=0`; the cost is still saved for `ravenseat cost` (GitHub #2).
- `review-item <task> <item> --done "<what>"` closes a finding fixed outside git as fixed (ref `outside-git`), instead of a wrong `--reject`.

### Changed
- Receive stops a delivery whose `ownerQuestions=<n>` has fewer registered questions, with the exact `ravenseat question` command, and sends it back as a fix round (`receiveChecks.unregisteredQuestions`).
- Every owner question carries "Recommend: X, because Y" (or why none), context and if yes / if no; a question without one shows "No recommendation: <reason>", and a new condition, lawyer question or owner task needs `--context`.
- The "focus ended" question says why the queue is paused and how many tasks are ready outside the focus.
- The context notice from 250k shows the owner nothing in any session; the model only gets a silent hint to keep answers short. Compaction, wind-down and a configured stop keep their messages.
- `ravenseat wait` ends a timeout with `TIMEOUT, nothing changed` and exit 0 instead of exit 10.
- The format canary is quiet on `pr-link` rows.

### Fixed
- The gates' "still running, N min" line counts its own ticks, so it no longer says "4 min" on the 5-minute line.
- Gate and inspection tasks own their test path (`tests/guards/` unless one is named) instead of the guard registry, so gates with different files run in parallel; the registry entry comes from a `WIRE` line.
- `plan edit --field category=...` sets `now_category`, and add, start and fill no longer warn that a mission names its own mission file.
- `setup --claude-md` in a project with only AGENTS.md writes `@AGENTS.md` into the new CLAUDE file, and doctor shows an `agents-md` INFO row when a CLAUDE file keeps AGENTS.md from loading.
- The control-file guard names the way out (Edit or Write, or a script in your scratchpad) and no longer denies a line that only reads a control file.
- Queue agents may run the read-only queue commands `settings`, `stats`, `doctor` (no `--fix`) and `setup --dry`.
- The format canary covers Claude Code up to 2.1.337: its new session metadata rows are quiet, and `pr-link`, `attachment` and `cost-state` are INFO (GitHub #4).

### Hardened
- The main session's `gh` commands that are not reads get Claude Code's permission dialog, "only if the owner asked for this post", also with `approvals.ask` off; denied in `dontAsk` and `bypassPermissions` (GitHub #4).
- CLAUDE.queue.md forbids any GitHub issue, comment, PR, gist or release unless the owner asked for it in this session, and doctor tells the owner to open the issues page with a ready line instead of "report at <url>" (GitHub #4).
- The push guard reads a line without its comments and heredoc or here-string bodies, in Bash and PowerShell; a heredoc it cannot pair leaves the rest unread (fail closed).
- A queue agent's queue call or orchestrator script call must be written plainly: a bracket, `$`, backtick, brace, backslash or `--%` is denied, and read-only commands take only allowed arguments.
- The control-file guard's plain reads take an allow-list of git, rg, sort and uniq options.
- A mission or prompt with a hidden bidi or control character gets one WARNING line at `add`, `edit`, `batch pack`, fill, resume and `cloud-package`.

### After you update
- Every GitHub write from the main session now asks, whatever `approvals.ask` says.
- Receive sends back a delivery whose owner questions were not registered with `ravenseat question`.

## 0.22.0 (2026-12-05)

**Queue agents see the tools the project has and get a clear no when they reach for a package that is not there, and the push guard asks the main session less often for nothing. Settings are easier to read, Git for Windows' own default no longer stops push-check, and an optional `.ravenseat/` folder keeps everything Ravenseat adds in one place.**

### Added
- `ravenseat setup --root .ravenseat` keeps the config, rules, docs and data in one `.ravenseat/` folder (opt-in); the root file wins when both exist, and doctor warns then.
- A fake secret in a test no longer stops the merge: a value that starts with `fake-` in a test path is named and logged as `secret-test-fake` (`secretScan.testPrefix`, default `fake-`, `""` = off).
- `ravenseat stats comms [--days n] [--transcript <path>] [--json]` shows per day how the orchestrator writes to you; counts only, no text.
- The orchestrator writes to you answer first and short (`communication.mode`, default `coworker`; `engineer` all technical, `default` none).
- Gate rows record `tree`, `setup_hash` and `toolchain`, and `ravenseat gates --health` shows how many runs an earlier green run on the same tree would have spared.
- Every mission has a short "Tools here" block: package.json scripts, devDependencies, `node_modules/.bin` names, the gates and the test command (`mission.toolCatalog`, on, about 150 tokens).
- `guards.agentPackages` lists npm packages a queue agent may run with `npx` although the project lacks them (default `[]`; a non-empty list is a weakened guard).
- Doctor suggests an install for a package agents asked for 3 or more times in 7 days; nothing is installed (`learning.packageSuggestAt`, 3, 0 = off).

### Changed
- The board's Settings: Show only what I changed (N) with Reset to default, Basic is what a new user needs, and every weakening opens one red dialog that unlocks after the slide.
- The context notice and stop in a session that is not the orchestrator point to compaction, and the model is told not to suggest a new session or a handover note.
- A queue agent's `npx` of a package the project does not have is denied instead of asked, with a pointer to the mission's tool list (`guards.agentNetwork`, default `deny`; `ask` keeps the question).

### Fixed
- A queue agent in a subfolder no longer gets `npx-unknown` for a package in the root `package.json`, and `cd <path> && npx <tool>` is judged by that path's packages when it is in the same repository.
- A track gate command stopped at the time budget says `TIMEOUT` instead of a red "failed", and gets no flaky rerun.
- With a `.ravenseat/` layout, the mission, catalog commands, doctor, setup, `pin-local --yes` and the control-file fingerprint all use the files where the layout puts them, and an unset `timeLog` follows `dataFolder`.
- Git for Windows' own `diff.astextplain.textconv = astextplain` no longer stops push-check, receive or merge after a Git update; `core.editor` and hooks still stop.
- `queue.mjs push-check` says `"push-check" is a ravenseat command: run ravenseat push-check.`

### Hardened
- A queue agent's `npx`, `bunx`, `pnpx` or npm/pnpm/yarn `exec`/`x`/`dlx` that sets another registry or config (options or variables) is denied under `guards.agentNetwork deny`. Known limit: `.npmrc`, `.yarnrc.yml` and `bunfig.toml` are not read.
- The push guard asks the main session, and denies agents, when a push hides in a heredoc, a pipe into node or python, a nested `$( )`, a push alias and other hidden forms; it asks less on lines it can read in full.
- The light review (`reviewer-light`) stays on until the quick gate has run real tests green and when the delivery changed what the quick gate runs; `ravenseat helpers off reviewer-light` turns it off.
- A real provider key behind the test prefix, a JWT without the prefix in its payload, or an unsafe prefix still stops the merge; every match on a line is judged, and long or crafted lines no longer slow the scan.

### After you update
- Queue agents are denied `npx` of a package the project does not have (`guards.agentNetwork deny`); `ask` keeps the question, or list the package in `guards.agentPackages`.
- The orchestrator now writes in `communication.mode coworker`; `default` turns the writing-style lines off.

## 0.21.0 (2026-12-04)

**You can step away and come back: `since` and `decide` turn what waits on you into one numbered list you answer in a line, the queue can be drained, a dead agent's work is saved, and a merged task can be undone. A Timeline and `schedule` show what ran and what comes next, installing is easier to get right, and the guards refuse a call when they crash or time out.**

### Added
- `pulse-check --until <HH:MM|ISO> [--max-ticks <n>]` gives an away loop an end (`LOOP END: <why>`), and the context hook says "The owner is back: stop the away loop now" when you write while a loop runs.
- With `awayLoop.offer` on (off by default, a loop costs tokens), a leaving phrase offers an away loop of `awayLoop.maxHours` (10).
- `ravenseat since` groups what waits on you (Decide before build, You must do yourself, Before release, Small findings to batch, Operations), numbered once with ids (`report.groupQuestions`, on).
- `decide --ids 1,3` right after `since` maps the numbers through since's list, and `decide --apply-recommended --ids <ids> [--except <ids>] [--partial]` takes `1-5,7`, `all`, `all except 4` or `explain 2` and refuses when the list changed.
- Owner questions: `ownerQuestions.mode` (`remind`, collected and never asked in a blocking dialog while anything can run, or `dialog`), `ownerQuestions.reminder` (`ladder`: shown in full once, then one line) and `ownerQuestions.format` (`brief`).
- `ravenseat orchestrator pulse` and `ravenseat receive` end with `N waiting on you: <ids>` while owner questions are open.
- `ravenseat pause --drain [--reason "…"]` stops new starts (exit 15, `start --force` passes) while running tracks finish; bare `ravenseat resume` lifts it, and show, pulse-check and the board say the queue is drained.
- docs/queue.md "Plain phrases": "I'm leaving", "back", "cut to n tracks", "back to normal", "stop new tasks" and "let them finish".
- After a merge in push mode owner: one line `N commits held on <base>, not pushed (say "push" when ready)` (`push.heldLine`, on).
- The Nth time a guard asks the same question in one session, the ask names what repeated and the smallest fix (`guards.askRepeatHint`, 3, 0 = off).
- `pulse-check` says `GONE <id>` when a running attempt's agent is gone, and `resume <id> --reason context` then saves its uncommitted work as one WIP commit and ends it (`resume.saveUncommitted`, on).
- `receive` tells a missing report (`REPORT MISSING`) from an unfinished track, and runs the gates in a detached worktree at the branch's exact tip when no worktree has the branch checked out.
- `ravenseat undo <id>` takes a merged task back out with one revert commit, after showing what else touches the same files and a y/N.
- The LOAD line says whose load it is (the queue's tracks against the memory in use) with a hint that fits the cause (`loadGuard.labelOutside`, on).
- `review-item <task> --map "<item>=<task|batch|fixed:sha>,..."` places many findings in one call, and `review-item <task> --round <n> --commit <sha>` closes every item of a round the commit fixed.
- `plan new --asked-in-chat` records that the owner questions were asked in the chat, and doctor warns on a key written twice in queue.config.json.
- `ravenseat setup --record`, `--data-folder <dir>`, `--settings local` and `--claude-md local`; setup first names a missing git repo, first commit or git identity, and never runs git itself.
- `ravenseat pin-local [--dir .ravenseat] [--refresh] [--yes]` keeps a pinned copy of the plugin in the project, and the update banner, `show` and doctor build the update command from where the plugin was read.
- `ravenseat doctor` has a `plugin` section with every install, its scope and version, and warns about an older copy or two installs on at once (`doctor.installCheck`, true).
- `ravenseat plan areas --prune` deletes areas the config no longer has, and `ravenseat project <pid> --rename <new>` or `--delete` moves or removes a project id.
- Reviewer FINDING lines can end with `| catchable_by: gate|probe|test|instruction|no` (`review.catchableBy`, off), and such findings propose a gate task or a mission line under `learning.proposals` (off).
- `ravenseat xreview pack|import|list|judge|cost` runs a review by hand: a neutral change package with secrets masked, the answer imported as finding log rows, a verdict per finding, and `--fix-file` for a fix round; the board's task panel shows them.
- Every finding log row names the stage that caught it; `ravenseat finding stages [--apply]` fills older rows, `finding stats [--days N] [--json]` shows where findings are caught, and `finding log` records findings from an outside review.
- Doctor names active gate guards with no red fixture (`learning.fixtureCheck`, true; `ravenseat guards fixture <G-n> <path>`), and an added test that returns before its first assertion gets a warning (`testWeakening.silentSkip`, true).
- add and start warn about a D or D+ task with no acceptance (`planChecks.criteriaClasses`, `["D", "D+"]`), a task over `planChecks.maxTaskMin` (180) minutes, mission paths outside the task's files and a task with no files or size.
- At receive, a GATE line whose file a test in the same delivery tests becomes a recommendation instead of a gate task, and a gate proposal says when its file is git-ignored (`gates.testCovers`, on).
- Review signal `loosening`: a delivery that makes a gate, check or guard less strict brings in `reviewer-security`, with `file:line` per hit (`review.signals.loosening.enabled`, on).
- Receive holds a track's claims against the time log (`receiveChecks.claims`, true) and a fix round to hard limits (`receiveChecks.fixRoundLimits`, true, `fixRoundMaxLines` 200); each breach is a WARN line, never a stop.
- Every compaction gets one short fixed focus, and a typed `/compact <focus>` replaces it (`compact.focus`, true); in compact mode auto the compaction is silent.
- A track that hits the same failure three times gets one neutral line (`loopHint.enabled`, `loopHint.repeats` 3), and a SILENT track gets a redacted local evidence snapshot (`silentSnapshot.enabled`, on).
- `ravenseat handover write --from <file> [--append]` writes the handover note in a store transaction.
- Doctor, pulse-check and the Checks tab name processes Ravenseat started that outlived their budget, and tracks far over their estimate (`processGuard.sweep` on, `processGuard.autoKill` false, `tracks.overtimeFactor` 2).
- `ravenseat heavy -- <command>` runs a test suite in a machine queue slot, tracks get a note when they run one without it (`processGuard.heavyQueue`, `warn`), and doctor shows who holds a gate slot.
- `ravenseat secrets scan [--history]` finds keys already in tracked files or old commits and changes nothing (`secretScan.historyDepth` 200, `secretScan.rescanDays` 14).
- Doctor says when Claude Code's Code Mode is on, and `ravenseat cost` counts REPL calls (`codeMode.policy`, `warn`; never sets the flag).
- `ravenseat store` lists the data folder's state files, and `store sweep --tmp [--dry]` removes orphaned tmp files.
- Settings for limits that were fixed before: `contextGuard.windDownK` (350), `contextGuard.stopOrchestratorK` (550), `trackContext.partialK` (280), 0 = off; the environment variables still win.
- Switches for guards that had none: `trackEnd.gate`, `readGuard.enabled`, `guards.stateFiles` (all true), `push.irreversible` (`deny`), `push.unreadAsk` (`ask`), `push.fullGateAsk` (true), `agentGuard.queueRules` (true), `guards.agentNetwork` (`deny`).
- Merge stops that can warn instead: `merge.partialStop`, `share.trackingGuard` (`stop`), `mergeGuard.mode` (`stop`; the floor still stops), `ownership.foreignStop` (`stop`), `ownerLog.check`, `doneCheck.enabled`; each weaker value is a weakened guard.
- `start.uncommittedCheck` (true) switches the rule that holds back a task owning a file uncommitted in the main tree.
- A Timeline tab shows what ran, what runs and the rough plan ahead (`board.timeline`, on in full; `board.timelineHorizonDays` 3; `board.timelineRows` `step`), with drag to reorder and a preview (`board.timelineDrag`, `board.timelineDragPreview`).
- The Timeline shows a P50 to P85 band per focus step and a backtest line (`board.timelineUncertainty`, on), and `ravenseat schedule` shows when each focus step is expected done.
- Track reports state a one-way or two-way door and a blast radius, shown in Decisions, `decide` and the PR body, display only (`mergeDanger.show`, on).
- Receive spots a new package, a migration, deleted files and unstated choices, and Decisions shows auto-approved proposals under Decided for you with how to undo (`decisionSignals.enabled`, on).
- Since you left: what merged, recovered, got stuck, waits on you and cost while you were away (`board.sinceLast` on, `board.sinceLastWindow` `last-seen`, `24h` or `7d`).
- The board counts what waits on you in the tab title, has keyboard shortcuts, quick filters, a History per card, a `Ctrl+K` palette and structured search like `class:D status:blocked age>2d` (`board.titleCount`, `board.shortcuts`, `board.quickFilters`, `board.palette`, `board.structuredSearch`).
- `ravenseat board open --task <id>` opens the board on that card, your own edits count in Changed 24 h and History, and Statistics shows how often the gates ran twice after a merge and the gate queue wait.
- An empty board offers a made-up demo board, locked down in its own folder (`board.demoOffer`, true).
- Sensitive zones (catalog kind `zone`) show at add and on the card, built plans are compared with their estimate, and a big plan can get a devil's advocate (`zones.detect` on, `plans.postCheck` on, `plans.devilsAdvocate` off).
- A large plan can be queued in stages behind one checkpoint question, and a large request is offered shaping first (`plans.checkpoint` `offer`, `add.largeBatchWarn` 5, `shape.nudge` `offer`, `plans.decisionNote` on, `plans.readyCheck` `advisory`).
- A task with acceptance criteria always gets the gap reviewer (`helpers.reviewer-gap.acceptance`, on), and a short plan review runs before a D+ or zone task starts (`planReview.mode`, `advisory`).
- A task can name its riskiest assumption, which the track tests first (`--risk-first`; `mission.riskFirst`, on).
- Catalog entries can reach tasks by class, domain, project, feature or label (`applies`), and the catalog excerpt names the installed version of each library a task imports (`catalog.depsExcerpt`, on).
- Catalog entries have a `kind` (decision, design, stack, dependency, not-building) and `except` paths; `catalog propose` writes the next free design choice (`catalog.captureAnswers`, `explicit`), and "Not building" entries flag matching proposals (`notBuilding.match`, on).
- `ravenseat catalog deps --audit` checks your lockfiles against OSV.dev, only when you run it (`deps.audit`, `manual`).
- The full gate before merge can run in a clean copy of the exact commit (`gates.runner`, default `worktree`; try `ravenseat gates --full --clean`).
- `ravenseat issues list|import|report` and `ravenseat pr` link GitHub issues to plans and tasks (`Refs: #12` at merge) and open one draft PR per batch after a push, each a preview first and your yes (`issues.refsTrailer` on, `issues.labelMap` off, `issues.onPush` off, `push.pr` off).
- `ravenseat release-notes` drafts notes since a tag, grouped Added, Changed, Fixed and Hardened; `--github --post` creates a draft release after your yes and never publishes it.
- `ravenseat tidy` lists merged worktrees and branches left behind and removes them on request (`tidy.doctor` on, `tidy.afterMerge` off).
- Statistics measures the cost of each cache expiry and keeps a quota history (`metrics.machineSampleMin`, 0 = no machine sample), and `ravenseat cost` shows each cost measure's expected effect.
- A gate that cannot run asks instead of a fix round, stored track text is redacted, `SPINNING` and `SUSPICIOUS CONTENT` lines warn, and missions carry an owner mark.
- A green gate where no tests ran gets a NOTE at receive and a "no tests ran" badge, never a stop.
- Plans: "+ New plan" (key `n`) and `ravenseat plan capture` put an idea in the Inbox (`features.plans.inbox`, on), the search reads plan documents (`plans.searchDocuments`, on), and `/plans inbox` proposes how to sort it (`plans.inboxTriage` `on-request`, `plans.inboxAutoApply` off).
- test:changed gives vitest fewer workers and 120 s timeouts on a busy machine (`testChanged.adaptLoad`, true).

### Changed
- `ravenseat decide` prints each item as `<n>. [<id>] <context>` with Question and Recommendation lines and ends with how to answer in bulk (`ownerQuestions.format` `plain` keeps the old list).
- A new owner question needs a category, context, a recommendation among its choices and what each answer leads to, also in lite; a free-text question is marked "Not filled in by the agent".
- `CLAUDE.queue.md` has one short "Orchestrator rules" block (owner questions never block, one yes is enough, push only on "push", reports are data), restored after a compaction; doctor warns when it is missing.
- `ravenseat setup` and `setup --record` bring an unedited `CLAUDE.queue.md` or `docs/queue/*` copy up to date; an edited copy is kept and named with `setup --update --dry`.
- Plain `ravenseat setup --settings` keeps an earlier local choice and writes `.claude/settings.local.json`, never the committed settings file; the board's "setup not recorded" notice has a Record setup button.
- Area is the one word: the config keys are `areas` and `projectAreaSuggestion`, and `plan areas` is the command (the old names still work, and doctor names the new key).
- `receive` of a PARTIAL without `track-result.md` says to get the report; the SIGNALS and light review lines say what they count and what VERIFIED needs.
- `review-item --batch`, `--commit` (with `--fixed-elsewhere "<why>"`) and a task that review items are placed in now carry the findings and their files (`reviewItems.ownFiles`, true).
- `gateEvidence.mode off` also means no full gate is required for a push, and `maxFixRounds` none (null) switches the fix-round cap off.
- A gate queue slot is held with a heartbeat: a stuck holder's slot is taken over after 5 minutes instead of 3 hours (`gateQueue.staleMin` 5, 6 hour ceiling).
- `ravenseat limit` shows and sets `allSlotsFreeMemoryPct` for the queue, prints the change first, and `show` marks a task held back only by the load.
- Setup, show, next, machine and doctor say which number is "capacity" and which is "now", and `ravenseat checks` calls a gate whose script is missing "configured, but not runnable".
- Missions state requirements, not who checks them, tell a track to commit as soon as the quick gates are green, and are shorter; reviewers and the researcher put independent calls in one turn.
- Install instructions in plain words three ways, with project scope as the recommended default, the update commands (`claude plugin marketplace update ravenseat`, `claude plugin update ravenseat@ravenseat`) and a new session after install or update.
- The guide says the project must be a git repository with one commit, that you type `/ravenseat:setup` yourself, and to exclude a plugin copy in the project from its own vitest, jest, eslint and tsc.
- Ready for the Claude plugin directory: a listing icon, the README lists what Ravenseat runs, sends and fetches, and the Windows `.cmd` shim is stored with CRLF.
- The README is rewritten around the board as a control center, with a new explainer GIF, new screenshots and four incognito AI reviews of Ravenseat, for fun.
- Faster commands on Windows: one `ravenseat merge` starts about a quarter fewer git processes (66 to 48).
- Statistics: five numbers on top, then Cost and tokens, Flow, Quality and Machine as folds, each chart with a "Does this look bad?" line; the context cap follows `autoCompactWindow`.
- Plans open on a Roadmap with horizons as columns, and a plan opens as a page with its document first (`plans.startView` `roadmap`, `plans.roadmapLayout` `auto`, `plans.roadmapFoldAfter` 8, `plans.leadFromDocument` on).
- Board: a clearer Timeline drop preview and Dependencies view, one-way doors first in `decide`, a reviewer's disagreement on the door in one sentence, Plans Filter and Sort menus, and a lower top bar (`board.mascot` `chatty`).
- Settings in lite puts `planReview.*` and `plans.checkpoint` under Full mode only, and marks `board.palette` as having no effect while `board.shortcuts` is off; lite help lists `undo <id>`.
- `ravenseat areas` shows one `without-area` entry, `settings set` and `mode` say "remember to commit" only when git tracks queue.config.json, and the setup smoke test cleans up its example project.
- Links in the plugin docs to files outside the plugin (INSTALL.md, README.md, CHANGELOG.md) go to GitHub, so they work in an installed plugin.

### Fixed
- The push guard no longer asks on a line of reads inside a loop that names push, in Bash or PowerShell.
- `CLAUDE SETUP CHANGED` no longer fires on a timestamp field alone, and names the changed fields (never values).
- A wrapped sentence that starts with WIRE is no longer read as a wiring item, and `add` checks only paths with a folder in a task's `source`.
- The quota forecast no longer says "at most 0 concurrent tracks", and `takeover` counts commits from before setup as the baseline.
- The owned-files lock starts with the agent's start record, so a task no agent picked up stays editable.
- `batch pack` keeps the packed tasks' bonus findings, files and minutes.
- The skills write `<dataFolder>` for the queue's files and point to sections that exist.
- The load guard lets one track start when none is running unless free memory is below a hard floor (`loadGuard.idleFloorFreeMemoryPct`, 5).
- `start <id> --force --scratchpad <dir>` writes the mission prompt as `fill --ids` does.
- Fewer false notes: mission paths under "Read also" or "Do NOT touch" headings, and one review item for the same file:line from two reviewers.
- A green delta review closes that reviewer's earlier HIGH and MEDIUM items (`reviewItems.deltaClose`, true), and `merge` stops on open review items before any git step (`reviewItems.stop`, true, off in lite).
- `merge --resume` reads the green base verdict the first run recorded, and `undo <id>` finds the merge on a base log over 1 MB.
- The hooks and the CLI work in a project whose package.json has `"type": "module"`.
- Setup no longer adds a .gitignore line for a path the project already ignores, and doctor prints a `fix:` line only under its own row.
- A pinned copy is no longer told to run `claude plugin update ravenseat@ravenseat`, and row types without cost make the canary INFO.
- No more hangs on a silent remote or tool: `cloud done`, the cloud branch delete, `gh` in gates and the CI watch, and `qa auto --run` have time limits (`gates.timeoutSec`, null = `baseGate.timeoutSec`, 900 s).
- Receive's claims read only the track's own commits, a failed `git show` is a WARN line, never "missing", and a fix round's guard rows count on the task it fixes.
- A project without a queue file shows an empty board with the demo offer.
- A worktree, a mission section pointer and a silent snapshot work under a Windows short path such as `RUNNER~1`.
- Board fixes: Timeline drag no longer selects text, edits and card moves stamp `edited_at`, a QA deviation records who answered, and layout fixes on a phone and from 1200 to 1440 px.
- Statistics: the token mix prices 1-hour cache writes and each model at its own price, the cache expiry cost is the extra cost, and the y-axis ticks are distinct.
- A fresh `catalog init` gives 0 warnings, concurrent `catalog propose` and `guards add` never share an id, and doctor warns on a bad `issues.labelMap`.

### Hardened
- A push or write guard that crashes, does not start or times out refuses the call instead of letting it through, also from Code Mode; the write guard gives up after 8 s and logs a `timeout` row (`guards.onHookFailure`, `block`).
- The push guard reads many more shell forms (PowerShell escapes and `-EncodedCommand`, `cmd /c`, `bash -c`, `env -S`, runners such as `sudo -u`, `$( )` as a command word); `guards.unreadCommand` (`agents`) denies a queue agent a hidden program.
- Queue agents may only read with the GitHub CLI: `gh api`, `gh auth`, `gh gist` and every write are denied.
- The push guard checks a first push of a long history for private files and refuses when git cannot list them.
- The write, control-file and private-read guards compare real paths, case folded on macOS as on Windows, and the shell reader keeps a backslash-escaped space in a word.
- Secrets in transcripts: the key scan reads every worktree, an agent printing a .env file is logged, .env values are redacted in stored text, and doctor warns about a .dockerignore that lets .claude/ in (`guards.secretReads` `log`, `redact.envValues` on).
- The key scan's hash is salted per data folder, so a short password cannot be guessed back.
- The queue write and `handover archive` commit through a journal, so a crash midway is finished or put back (`store.journalRecover` `auto`; `store journal drop <id>`).
- State files are written atomically with retries, plans.json keeps a `.prev` copy, and concurrent writers keep every row.
- Gate, done and base runs register themselves and can run at below normal priority (`processGuard.register` on, `processGuard.lowerPriority` off).
- The merge lock and the `ravenseat wait` lock take over a lock whose process is gone at once and never one that still runs.
- `ravenseat finding log` and `finding stages --apply` refuse inside a track worktree, and `catalog accept` writes in one store transaction.

### After you update
- Run `claude plugin marketplace update ravenseat` and `claude plugin update ravenseat@ravenseat`, then start a new session (in the desktop app, or restart it): a running session keeps the old skills and agents.
- Run `ravenseat setup --update --dry`, then `--update`: it brings unedited `CLAUDE.queue.md` and `docs/queue/` copies up to date (they get the new "Orchestrator rules" block, and doctor warns until they have it). An edited copy is kept and named.
- The push and write guards now refuse when they crash, do not start or time out (`guards.onHookFailure` `block`; the write guard gives up after 8 s). Queue agents may only read with the GitHub CLI.
- New and on by default, all 0 tokens unless they fire: `report.groupQuestions`, `resume.saveUncommitted`, `gates.testCovers`, `push.heldLine`, `loadGuard.labelOutside`, `guards.askRepeatHint` (3), `redact.envValues`, and `review.signals.loosening.enabled` (one security review only when a delivery loosens a check). `awayLoop.offer` is off, since a loop costs tokens.
- The config keys `modules` and `projectModuleSuggestion` are now `areas` and `projectAreaSuggestion`. The old names are still read, and doctor names the new key.
- A stuck gate queue slot is taken over after 5 minutes instead of 3 hours (`gateQueue.staleMin`).
- No setting you set yourself changes its value on update, and no guard is turned off.

## 0.20.0 (2026-11-19)

**The board holds up with large queues and keeps its layout still, tracks read less of large files, and Windows opens no console window per git call.**

### Added
- Focus: one task can be a step (`task:<id>`), and `ravenseat focus add <step|id> [--at <n>]` and `focus remove` change the list in place, also from the board.
- Board: the Focus tab is one ordered list with a "What happens now" line, Settings come in six tabs with a help, and Checks groups its suggestions by category.
- Tasks: a `description` field for people, shown in the board panel and `ravenseat info` (`--description`; a soft limit of 320 characters).
- Read guard: a refused whole-file Read lists the file's outline (`readGuard.outline`, on), and `ravenseat cost --reads` lists the files tracks most often read whole.
- The new-version notice reaches `ravenseat show` and doctor, and `ravenseat update dismiss` hides a version (`updates.check`, on; the old `board.updateCheck` still works).
- `ravenseat controls dismiss` stops the push question about missing checks for this project; `restore` undoes it.
- Owner questions: an optional background with `ravenseat question <id> --context "..."`.

### Changed
- Focus: a new focus fills free slots by default (`focus.restDefault`, `fill` or `wait`, default `fill`).
- Merge: a PARTIAL delivery merged with `--allow-partial` stays in review; next is `ravenseat resume <id> --reason context`.
- Board: the side panel floats over the board (`board.panelMode`, default `float`; `beside` docks it), with AA contrast in light and dark and plainer words.
- The README explains what Ravenseat does, checked against the code.

### Fixed
- Windows: no console window per git call under a detached run (`windows.hideConsoles`, on).
- Board layout fixes: the top bar, focus line and tabs keep a fixed size, menus stay inside the window, and the gear closes Settings on a second click.
- Missions list the task's documents first with paths that work from the worktree.

### Hardened
- Board: a banner says when the board lost contact with its server or why the data is old, and Focus holds up at 50+ steps (limit 500).
- Tasks: a long inline mission moves to `mission/<id>.md` (`queue.missionInlineMax`, 16000, `0` off), and links that lead nowhere are named (`links.addWarn`, `links.doctor`, on).

### After you update
- On Windows, detached runs start everything below them hidden (`windows.hideConsoles`, on). `false`, or `RAVENSEAT_HIDE_WINDOWS=off` for one shell, shows them again.
- A long inline mission moves to a mission file at add and edit.
- No setting changes its value on update, and no guard is turned off.

## 0.19.0 (2026-11-18)

**Settings and checks are easier to read and quieter, the board key stays out of Claude's view, the review gate shows before merge, and overrides and owner-mode pushes ask in the permission dialog. No protective default is weakened.**

### Added
- `ravenseat settings <key>` shows one setting in full; rows say what they protect against and what they need (`[needs <key>]`, `[no effect now: <key> is off]`).
- Board: reviews k/n on a Review card, and every merge override is counted.
- Checks: Add to gates.quick for an unused gate guard (`ravenseat checks quick-add <G-n>`), Build as gate for a class that keeps coming back (`ravenseat checks build-gate <class>@<area>`), and `ravenseat guards add --class <class> --area <path>`.
- Checks: recipe damping (`learning.recipeDamping`, on; `ravenseat checks recipe <id> show|damp|auto`) and database probe recipes (`learning.dbProbes`, off), which check the host first and roll back.
- Format canary: doctor and a card say when Claude Code writes an unknown transcript form (`client.canary`, on).

### Changed
- `ravenseat board` opens the board in your browser and prints the link without its key (`board.hideKey`, on).
- Settings in sixteen groups with plainer titles, and `learning.idleGuardInfo` is folded into `learning.idleGuardDays` (7, `0` off).
- Lite: `wiring.stop`, `scopeNotes.drift` and `features.focus` are off by default (still on in full).
- Quieter checks: general ideas fold under More ideas, receive notes are one line per kind (`receive <id> --all` for all), and the banner counts only guards.

### Fixed
- A gate whose merge dies no longer runs on for ever.
- Cost: a usage limit in the newer API error form counts as a rate limit, and the estimates for Fable 5.2, Mythos 5.2 and Sonnet 5.5 are corrected (they came out too high).

### Hardened
- The main session's overrides and an owner-mode push ask in the permission dialog (`approvals.ask`, `push.ownerAsk`, on); with no one to see a dialog the answer is deny.
- A queue agent cannot write the main tree's control files, shell forms included, and the guards log what they decide (`controlFiles.guard`, `controlFiles.fingerprint`, `guardLog.enabled`, on).
- Doctor names an important gap even when its card is set aside.

### After you update
- `ravenseat board` opens the board itself and prints the link without its key. `ravenseat board open` (or `--follow`) opens it again; a script that wrote to the board needs `--key-file`. `board.hideKey` off gives the old start line.
- `learning.idleGuardInfo` is now part of `learning.idleGuardDays` (0 = off, default 7); an old `"idleGuardInfo": false` still turns the line off.
- In lite, `wiring.stop`, `scopeNotes.drift` and the Focus tab are off unless queue.config.json sets them.
- No key is renamed apart from the folded idle guard row. `receive <id> --all` prints every scope and catalog note.
- No setting changes its value on update, and no guard is turned off.

## 0.18.0 (2026-11-17)

**A project catalog of helpers and design choices reaches the track and the reviewer, the Checks tab gets its own page, and a check over its time budget leaves no processes behind. The new stops are off until you turn them on.**

### Added
- Catalog in `docs/queue/catalog/`: stack, reusable building blocks and design choices (`ravenseat catalog init|show|check|find`); the mission and review package get the part that meets the task's files.
- Catalog: a design choice can carry a `check` rule run at receive (`catalog.checks`, on); it stops the merge only with `catalog.checkStop` (off), and `merge --allow-catalog` is the logged override.
- Receive: NOTE lines for a helper written again, new folders, duplicate packages and drift (`scopeNotes`, on), plus two opt-in drift guards, `scopeNotes.driftGap` and `scopeNotes.driftWarn`.
- Checks: a copy detector in CI, and the tab's own page `plugin/docs/checks.md`.

### Fixed
- A check over its time budget ends with its whole process tree.
- Checks: a set-aside card that no longer applies can still be brought back, and the database rules card hides when probes exist.
- API errors in the newer transcript form are counted.

### Hardened
- Claude Code formats are read in one place behind a client adapter; the push guard still denies a forced push if it breaks.

### After you update
- Catalog `check:` rules run at receive and warn (`catalog.checks`, on). Turn on `catalog.checkStop` to stop the merge; `--allow-catalog` is the logged way past. `catalog.index`, `scopeNotes.driftGap` and `scopeNotes.driftWarn` are off.
- API errors in the newer transcript form are counted, so rate limit and overload figures can go up from 0.
- A card you set aside stays under Set aside even when it no longer applies, so you can bring it back.
- No setting changes its value on update.

## 0.17.0 (2026-11-16)

**Review findings are tracked to a close, every caught failure lands in one local finding log classed by a rule, a fix needs a red test first, and a class that comes back past its guard lights the red dot. New stops are off until you turn them on, except the merge wait for reviewers' findings.**

### Added
- Reviews: findings are tracked to a close. Merge waits for each chosen reviewer and stops on a HIGH (`--allow-unreviewed`, logged); each finding is a review item to close before done.
- Finding log: every check that catches a failure adds one local row, classed by a rule register (`docs/queue/failure-rules.json`), with the new classes `duplication` and `scope-drift`.
- Checks: "A guard did not hold" lights the red dot when a class comes back where a guard was.

### Changed
- A fix needs a red test first: a warning at receive, and a merge stop with `gates.redOnBaseStrict` (off).
- Proposals share one cap of three across inspection, GATE lines and the finding log (`learning.proposals`, off).
- The FAQ is tidied up.

### After you update
- A merge waits for a FINDINGS report from each chosen reviewer and stops on a HIGH. `--allow-unreviewed` is the owner's logged way past. Close each finding with `ravenseat review-item`; lite keeps that done stop off.
- A fix task without a proven red test gets a warning; turn on `gates.redOnBaseStrict` to make merge stop.
- Guard proposals are off until `learning.proposals`; the shared cap of three may show fewer waiting proposals.
- The finding log stays in the data folder. Without `docs/queue/failure-rules.json` the core rules apply.

## 0.16.0 (2026-11-16)

**Review findings get one line form, new opt-in guards find keys in .mcp.json, broad shared permissions and probes aimed at a shared database, and the queue files can be shared in git on your word.**

### Added
- Reviews: every finding is one FINDING line, LOW included.
- Opt-in guards: keys in `.mcp.json` and approved commands (`secretScan.allowlist`), broad shared permissions (`permissionsCheck.enabled`), probes against a shared database (`dbGuard.localOnly`), the project's `.gitignore` (`gitignoreCheck.enabled`) and a key a track commits (`secretScan.atReceive`); `ravenseat secrets clean` helps.
- Sharing: `ravenseat share on --yes` puts the queue files in git; `privatePaths` keeps folders out of git and reads.
- Checks: more cards, among them a Database group, SHA-pinned Actions and flaky tests.
- Setup asks about parallel tracks and a daily budget, and `ravenseat limit noAgentMin <n>` (15) is new.

### Changed
- `ravenseat machine` counts the checks, not the agents, and a merge that started tracks ends with START NOW.

### After you update
- Reviewers report with FINDING lines (`FINDING <code> <H|M|L> <mark> <class> @ <place> | <sentence>`). Your own reviewer prompts should use the same form; an unreadable line counts as class `other`.
- With sharing off, the push guard and `merge` deny a commit that tracks a data folder file. `ravenseat doctor --fix` writes the `.gitignore`, and `ravenseat share on` shares on purpose.
- The new guards are off until you turn them on; the Checks tab has a card for each.

## 0.15.0 (2026-11-14)

**What a diff adds can bring in the security reviewer, stack packs add your stack's risky calls after your yes, and the cost numbers lead with the last measured week.**

### Added
- Review signals: sign-in, secrets, URLs from data and raw HTML bring in `reviewer-security` (`review.signals`).
- Stack packs: about 30, written to `review.packs` only after `ravenseat checks packs --apply`.
- Checks: skipped important suggestions come back in one click, with a red dot (`checksPanel.marker`, on).

### Changed
- Docs: the cost numbers lead with the last measured week.

### After you update
- A diff with sign-in or session changes, a secret, a request URL built from data or raw HTML gets `reviewer-security` on top of its class. `review.signals` narrows or switches a signal off (a weakening that doctor names).
- Stack packs change nothing until `ravenseat checks packs --apply`. `ravenseat checks marker off` hides the red dot.

## 0.14.0 (2026-11-13)

**Fewer turns per round and nothing left unwired: one-call pulse ticks, wiring items that stop done, read-first missions, a narrow researcher agent, and order in the gate queue.**

### Added
- `ravenseat pulse-check`: the pulse in one read-only call, `SILENT` (exit 0) or `ACTION: <n>` (exit 13).
- Wiring items stop done: a track writes `WIRE` lines, closed with `ravenseat wiring <id> <item> --commit <sha>` or `--reject "<reason>"` (`wiring.stop`, on).
- Missions open with a read-first list, and a narrow `researcher` agent takes the orchestrator's own analysis.
- Gate queue order (base, receive, track; `gateQueue.agingMin` 10) and a load factor in `ravenseat gates --health`.

### Changed
- `reviewer-security` has five web security checkpoints, and the orchestrator stays quiet between tool calls.

### Fixed
- Hooks clean their temp state, a track's own gate run says it is not evidence, `add` names an unknown field, and triage reads `owner_db`.

### After you update
- A vendored install runs `node scripts/install.mjs <project>` once more to get `.claude/agents/researcher.md`.
- `done` can refuse while `WIRE` items are open. If `ravenseat merge` stops there, apply and close the items, then run `ravenseat merge <id> --resume`. `wiring.stop false` turns the stop off.

## 0.13.0 (2026-11-13)

**Long calls no longer stall a session, and `ravenseat cost` shows where the turns go. The README opens with a short explanation GIF.**

### Added
- Wait mode: `gates`, `receive` and `merge` block at most `wait.blockSec` (280 s), then print a `RUNNING` line.
- `ravenseat cost`: Turns and tools per agent type (`cost.contextThresholdK`, 200).

### Changed
- README: a 40 second explanation GIF, and long calls run in the foreground.

### After you update
- A `gates`, `receive` or `merge` call over 280 s returns with a RUNNING line (exit 75); run the `Next:` command it prints. `ravenseat settings set wait.blockSec 0` gives the old behaviour.

## 0.12.0 (2026-11-13)

**Failures that keep coming back become guards, fix rounds get cheaper, and the README shows the cost against doing the work yourself in one chat.**

### Added
- Inspection queue and guard registry: a failure seen in two tasks becomes one guard proposal `INSP-<n>` (`ravenseat inspection`), and built guards are listed in `ravenseat guards`.
- Fix rounds continue the agent that delivered while it is warm (`fixRound.continueWithinMin` 60), and the review after one reads only the new commits.

### Changed
- A new fix agent gets a short mission, and the README compares cost with one chat.

### Fixed
- CI failures across matrix jobs count once, and the fix brief no longer lists the package's own `mission.md`.

### After you update
- The inspection queue is on: nothing runs until you approve a proposal. `ravenseat cancel <id>` rejects one, `ravenseat inspection snooze <id>` holds one, and `ravenseat settings set inspection.mode off` turns it off.
- A fix round can print `CONTINUE <id> (fix round N)`: send its SendMessage line to the agent that delivered. `--new-agent` gives the old behaviour; `fixRound.continueWithinMin 0` turns it off.
- The review after a fix round gets only the new commits; `ravenseat receive <id> --full-review` gives the whole package.

## 0.11.0 (2026-11-12)

**Know where the cost goes and keep Claude's instructions small; the push guard denies destructive pushes even on an internal error, and the `ask` helper starts without your CLAUDE.md.**

### Added
- Instruction size: doctor rows and `ravenseat instructions [--plan]`, which proposes a split and never writes (`instructionSize.mode`, `warn`).
- Cost: per-turn measurements, Where the cost went, week over week, and `ravenseat gates --health`.

### Changed
- The `ask` helper starts without your CLAUDE.md, and per-class cost counts tasks by start date.

### Fixed
- Fix rounds are counted apart from build, and the push guard denies a forced push, a branch delete and `--mirror` even on an internal error.

### After you update
- `ravenseat doctor` has an `instructions` row. If it warns, `ravenseat instructions --plan` proposes a split; nothing changes until you make it. `ravenseat settings set instructionSize.mode off` turns the advice off.

## 0.10.0 (2026-11-12)

**History moves out of the hot files and every command starts faster; `next` and `show` on a large history went from about 20 s to 2-3 s.**

### Added
- History: the time log rotates per month (`history.rotateTimeLog`), and done tasks move to `queue-archive.json` after `history.archiveDoneAfterDays` (30); every reader still finds them.

### Changed
- Every `ravenseat` command runs in one process and loads only what it needs; `cost` is much faster.

### Fixed
- `ravenseat helpers scan` and `add` read frontmatter keys as YAML does. An approved helper may now scan red.

### After you update
- Nothing moves at once: the first done tasks move to `queue-archive.json` about 30 days after the update, and the time log rotates on its first write in December.
- A script of your own that reads `times.jsonl` or `queue.json` directly sees only the current month and the tasks not archived; older rows are in `times-YYYY-MM.jsonl` and `queue-archive.json`.

## 0.9.0 (2026-11-12)

**Every setting in one place and no guard weakened by accident; merge rests on ravenseat's own evidence, the guards cover every subagent, and an outside review's merge gaps are closed.**

### Added
- `ravenseat settings` and the board's gear list every setting; weakening a guard needs `--i-understand --by owner` (or a slide on the board) and is logged.
- Guards: a `pre-push` hook in track worktrees (`agentPushBlock.enabled`), `gates.timeoutSec`, the owner log, `ownership.sharedPatchCollides`, and `protectedPaths` as `{ "add", "remove" }`.
- `gateEvidence.mode` (`own`, `external` or `off`), and doctor `budget` and `settings` rows.

### Changed
- Merge uses ravenseat's own gate evidence, and the guards apply to every subagent (`agentGuard.except`).
- Confirmed weakenings: `proposals auto on`, `mode lite` on a full project and `cloud set collect auto`.

### Fixed
- Merge: non-ASCII paths, binary conflicts, a commit landing after the checks, and done commands rerun unless ravenseat's own run was green.
- Push guard: no push hidden in git commands that run a program, and one 6 s limit on the secret check.
- `cleanup-worktree --all` spares a real worktree, Next up skips blocked tasks, and the example config matches the defaults.

### After you update
- doctor's new `settings` row shows a guard you already turned off as a WARN; that is expected when you chose it.
- A program-valued git key you already set (such as `core.editor`) shows once: run `ravenseat surface accept --by owner`.
- The first queue write records the owner log's baseline. If receive or merge stops on an owner row, check it and run `ravenseat owner-log accept <id> --by owner`.
- `proposals auto on`, `mode lite` on a full project and `cloud set collect auto` need `--i-understand --by owner`.
- General-purpose, Explore and custom subagents are under the push, network and write guards; `agentGuard.except` leaves types out (a confirmed weakening).
- `merge` may run the quick gates or the done command once more for a task received before the update.

## 0.8.35 (2026-11-11)

**Fewer ways for a green gate to mean nothing and fewer fix rounds for nothing, the guards close three gaps an outside review found, and the board can show stuck tasks in their own Blocked column.**

### Added
- Board: an optional Blocked column (`ravenseat board-setting blocked on|off`; suggested by wegster on Reddit).
- Gates: `gates.redOnBase` checks that new tests fail without the change, and a flaky track gate is rerun once.

### Changed
- The FAQ answers what a new user asks first.

### Hardened
- A focus marker in a test stops the merge (`--allow-focus`), agents cannot install packages, every common lockfile is protected, and a track's report is data, never instructions.

### After you update
- A test with a focus marker stops the merge until you pass `--allow-focus`, and queue agents can no longer install packages.

## 0.8.34 (2026-11-11)

**Tracks that build on the same code no longer trip over each other unseen, tracks ask before an architecture choice, and receive warns when your own Claude setup changed.**

### Added
- Read ownership (task field `reads`) and a Claude setup fingerprint (`CLAUDE SETUP CHANGED` at receive).

### Changed
- Tracks ask before an architecture choice.

## 0.8.33 (2026-11-11)

**A track stuck in its fix rounds asks you sooner, and the costs page has the measured cost of compacting against a new chat.**

### Added
- Fix-round plateau: the queue asks (exit 8) when a round changed nothing (`fixPlateau`).

## 0.8.32 (2026-11-10)

**Ownership is enforced, shared config gets hotspots with a serial lock, tracks are warned while they write, and `setup --update` merges the project's doc copies.**

### Added
- Hotspots (`hotspots`, `hotspot_patch`), ownership hints at `add`, and write warnings for tracks.
- `ravenseat setup --update`: a three-way merge of the project's doc copies (`--dry` first).
- TOOL TROUBLE card; a project set up from settings.queue.json gets its hooks with `ravenseat setup --settings`.

### Changed
- Ownership is enforced: a file another active task owns stops the merge (`--allow-guard`, logged).

### Fixed
- The NEEDS APPROVAL card shows in a real session.

### After you update
- A merge stops on a file another active task owns; `--allow-guard` is the logged way past.

## 0.8.31 (2026-11-10)

**A track's own choices are in front of you before the merge, a track waiting on a permission prompt gets a card, queue.json keeps copies at a few ages, and `ravenseat explain <ID>` says why a task stands where it stands.**

### Added
- Receive shows a track's Assumptions, and a NEEDS APPROVAL card shows a waiting permission prompt.
- Rolling queue.json copies (`stateSnapshots.tiers`) and `ravenseat explain <ID>`.

### Fixed
- Gates in an outside linked worktree, `prepare-track --continue`, and `fill --ids A,B`.

## 0.8.30 (2026-11-08)

**A project without git, or without a first commit, gets a clear stop and a card.**

### Added
- A first-commit card for a project without git.
- Doctor warns about a gate program not on PATH (it uses doctor's PATH), and the cost guard watches a class's first track.

### Fixed
- `start` and `fill` refuse without a first commit, doctor names missing git, and `resume` names uncommitted work. Unclear requirements are not verified yet.

## 0.8.29 (2026-11-08)

**New warnings catch checks that check nothing, cloud tracks work on a normal subscription, and a red team page and a FAQ explain what Ravenseat is tested against.**

### Added
- A red team page and a FAQ.
- Warnings for a test left with no assertions, gates that check nothing, and `set <id> done` on unmerged work. Removing some assertions while one remains is not named, and green means your checks passed, not that the change is right.
- Cloud tracks on a normal subscription (`features.cloud`, `cloud collect`, `cloud-go`), and `ARCHITECTURE.md`.

### Fixed
- Merge: its gates always get a time budget, and it stops before `git merge` with uncommitted work in the way.
- Simultaneous receives, dependency cycles and hand-edited tasks are handled.

## 0.8.28 (2026-11-07)

**A lock nobody holds no longer stops your commands.**

### Fixed
- Windows: an empty lock folder nobody holds is taken after 2 seconds.

## 0.8.27 (2026-11-07)

**Ravenseat now pauses at the subscription's usage limit instead of starting work that cannot finish, and each check cleans up its own temp folder.**

### Added
- Pause at the usage limit (`usageLimit.pause`; `ravenseat limit usageLimit clear`), tested on recorded signals.
- Each gate run gets its own temp folder (`gateTemp.enabled`), and doctor has a `temp` line.

## 0.8.26 (2026-11-07)

**Heavy checks now take turns across the whole machine, and `ravenseat machine` suggests how many tracks your PC can carry.**

### Added
- A shared queue for heavy checks (`QUEUE_GATE_QUEUE=off` turns it off), `ravenseat machine [--measure]` and `--version`. `ravenseat merge` holds the merge lock while it waits for a slot, and macOS and Linux are untried.

### Changed
- Track proposals skip the batch queue, and missions explain new work and PowerShell 5.1.

### Fixed
- A time budget stops the whole process tree, and merge warnings reach the owner.

### After you update
- Run `ravenseat setup --overwrite` (it replaces your edits in the copied files; `--dry` lists them first), and commit.

## 0.8.25 (2026-11-06)

**A track can now propose work with only an id, a title and a mission, and the owner sees the proposal in `ravenseat show`.**

### Changed
- Proposals need only `id`, `title` and `mission` (database work sets `"class":"D"`), and `show` lists them.

### Fixed
- Mission texts: no `edit-many` advice, and `gates.log` is a file.

### After you update
- Run `ravenseat setup --overwrite` (it replaces your edits in the copied files; `--dry` lists them first), and commit.

## 0.8.24 (2026-11-06)

**The plugin and its command are now called `ravenseat`. `cq` is gone, with no alias.**

### Changed
- Renamed to `ravenseat`: plugin, CLI, skills and agents. A new CI workflow is `ravenseat-gates.yml`; delete an old `cq-gates.yml` if you run `setup --ci` again.
- Tracks may add proposals from their own branch, and more manifests count as dependency files.

### Fixed
- `ravenseat init` on a `master` repo writes the current branch, and ignores `.claude/worktrees/`.

### After you update
- `claude plugin update cq@ravenseat` fails (ignore the 0.8.23 banner), and once the marketplace updates the `cq` hooks, the push guard among them, are off. Swap it in a terminal (add `--scope project` to the first and last line for a project install; your queue data stays):
  ```
  claude plugin uninstall cq@ravenseat
  claude plugin marketplace update ravenseat
  claude plugin install ravenseat@ravenseat
  ```
- Then ask Claude Code in the project to run `ravenseat setup --overwrite --settings`, and commit.
- Change scripts of your own that call `cq`. The old `_` lines in `queue.config.json` are harmless.

## 0.8.23 (2026-11-06)

**A Checks tab turns missing checks into suggestion cards, and the push guard reads more forms.**

### Added
- `cq checks` and a Checks tab with suggestions as cards, plus `dependencyFiles` and `identity.allow`.

### Changed
- `gitSurface` warns in lite, a forced push to an allowed branch asks, and doctor and setup are quieter.

### Fixed
- The push guard reads more forms (Monitor, quoted letters, brace lists), and `cq finding` and `takeover` handle edge cases.

## 0.8.22 (2026-11-05)

**`cq wait` checks on tracks every 5 minutes, and pull request flows get their own push setting.**

### Added
- `cq wait` checks tracks every 5 minutes, with `ROUND WITHOUT AGENT` and silent-track cards.
- `cq guidance quiet` and `push.allowBranches` for pull request flows.

### Changed
- The merge guard has a floor `protectedPaths` cannot remove, and `git push --tags` is denied.

### Fixed
- A board answer wakes `cq wait`, plus small doctor and push-check fixes.

### After you update
- `git push --tags` is now denied, and the merge guard's floor holds whatever `protectedPaths` removes.

## 0.8.21 (2026-11-05)

**`cq resume` frees the branch itself for a clean PARTIAL continuation.**

### Changed
- `cq resume` frees the branch itself for a clean PARTIAL continuation, with clearer messages.

### Fixed
- Owner answers stay first in the brief, and an unstarted base fix task is cancelled when the base goes green.

## 0.8.20 (2026-11-05)

**`cq show <id>`, and the board's push line matches push-check.**

### Added
- `cq show <id>`.

### Changed
- The board's push line matches `cq push-check`, and quoted heredoc text is not read as commands.

### Fixed
- An expired orchestrator no longer looks alive, and the board's counters agree.

## 0.8.19 (2026-11-05)

**You can answer a track's question when you resume it, and merge stops on a PARTIAL delivery.**

### Added
- Answer a track's question with `cq resume <id> --reason context --answer "<text>"`, and `cq edit --files`.

### Changed
- `cq merge` stops on a PARTIAL delivery unless you pass `--allow-partial`.

### Fixed
- Detached worktrees are found, `cq fill` says which tasks hold the slots, and texts are clearer.

### After you update
- `cq merge` stops on a PARTIAL delivery; pass `--allow-partial` to merge it anyway.

## 0.8.18 (2026-11-04)

**The first push is scanned for secrets, and a migration from a task that does not own it stops the merge.**

### Added
- The first push is scanned for secrets, `cleanup-worktree --abandon`, and a place on `GATE` lines.

### Changed
- A migration from a task that does not own it stops the merge.

### Fixed
- A track's owner question reaches `receive`, `decide` and the board, and output is no longer cut.

## 0.8.17 (2026-11-04)

**A merge resume cleans up when the project path is spelled another way.**

### Fixed
- `cq merge --resume` cleans up when the project path has another spelling than git prints.

## 0.8.16 (2026-11-04)

**Dependencies in lite, and setup reads the branch and checks from the project.**

### Added
- `cq add --depends` in lite, and a warning when a task owns a protected path.

### Fixed
- `cq setup` reads the branch and the checks from the project, merge stops reach the owner, a whole merge cleans up, and doctor and fill warn about a refused git identity.

## 0.8.15 (2026-11-04)

**Track reports go to `track-result.md`, and merge refuses while the quick gates are red.**

### Fixed
- Track reports are written to `track-result.md`, since subagents may not write `report.md` (still read).
- `cq merge` refuses while the last receive's quick gates are red (`--force-red-gate`, logged).

## 0.8.14 (2026-11-04)

**`cq kickstart` gives one next step for your checks, and known bugs can become gate tasks.**

### Added
- `cq kickstart`: one next step for your checks, `kickstart gates --apply` and `kickstart add`.
- Known bugs can become gate tasks from a `GATE` line or `cq gate` (`gates.fromKnownBugs`, `propose`).

### Fixed
- `cq init` and `cq setup` stop outside git in a plugin install.

## 0.8.13 (2026-11-04)

**Every task gets a verification status, and a project with no CI or gates hears about it.**

### Added
- `NO CHECKS RAN`, and a verification status per task (verified, audited or unverified).

### Changed
- A project with no CI or no gates hears about it: the push guard asks (`push.controlsWarning`), and K tasks get `reviewer-light`.

### After you update
- In a project with no CI or no gates the push guard asks before a push (`push.controlsWarning`).

## 0.8.12 (2026-11-04)

**Git hooks and config are compared against a baseline, and checks run without tokens and cloud keys.**

### Added
- `gitSurface`, `cq surface`, `cq unlock` and `cq attempt list|close`.

### Changed
- Checks run without tokens and cloud keys, and git hooks and config are compared against a baseline.

### Fixed
- Only the orchestrator writes gate evidence, and a live lock holder is never taken over.

### After you update
- A check that reads a token from the environment fails until it gets the value another way.
- After installing husky or lefthook, or changing a git alias, run `cq surface accept --by owner`.

## 0.8.11 (2026-11-03)

**`cq init` ignores the data folder on Windows short paths and symlinks too.**

### Fixed
- `cq init` adds the data folder to `.gitignore` on a Windows short path or a symlink.

## 0.8.10 (2026-11-03)

**No user-visible changes.**

## 0.8.9 (2026-11-03)

**The docs match the code on security.**

### Fixed
- Docs match the code on security.

## 0.8.8 (2026-11-03)

**A shorter README.**

### Changed
- README cut to about half, with new docs pages for what left it.

## 0.8.7 (2026-11-02)

**A chat-first Quick start.**

### Changed
- README: a chat-first Quick start.

## 0.8.6 (2026-11-02)

**New board screenshots.**

### Changed
- New board screenshots.

## 0.8.5 (2026-11-02)

**The README in four main points.**

### Changed
- README: four main points.

## 0.8.4 (2026-11-02)

**`cq init` keeps the queue data out of git.**

### Changed
- `cq init` adds the queue data folder to `.gitignore`.

## 0.8.3 (2026-11-02)

**The README opens with autonomy.**

### Changed
- README opens with autonomy.

## 0.8.2 (2026-11-02)

**The README says what Ravenseat checks and what needs a boundary outside it.**

### Changed
- README: what Ravenseat checks against what needs a boundary outside it.

## 0.8.1 (2026-11-02)

**Merge survives interruptions, and queue agents are locked down.**

### Added
- `cq merge` survives interruptions (`cq merge <id> --resume`), `queue.json.prev`, and more secret rules.

### Changed
- Queue agents are locked down, and `protectedPaths` covers more.

### Fixed
- A broken `queue.config.json` stops the CLI, and the secret precheck scans every pushed commit.

## 0.8.0 (2026-11-02)

**Measuring, a safety baseline, gate evidence bound to the commit, and the owner flow with `cq wait` and Decisions.**

### Added
- Measuring: transcript metrics, event rows, quality figures and `cq cost` views.
- Safety baseline: doctor checks, a secret scan before a base push and `cq setup --ci`.
- Gate evidence bound to the sha, a done lock with `acceptance` criteria, and a write guard hook.
- Owner flow: `cq wait`, `/cq:decide` with the Decisions tab, and a focus end that pauses and asks.
- Reviews: `/cq:review <area> [<lens>]`, decide or ask, and gates from incidents.
- Base and CI: CI watch after a push, a flaky rerun before freezing the base, and `cq conflicts`.
- `cq ask <id>` answers a question about an earlier track.

### Fixed
- Incremental compaction counts, shell-free worktree cleanup and more doctor checks.

## 0.7.0 (2026-11-02)

**New name: Ravenseat.**

### Changed
- New name: Ravenseat, with the logo on the board; the plugin is still `cq`.

### After you update
- Move an existing install: `/plugin marketplace remove claude-code-queue`, then `/plugin marketplace add vegardjorg/ravenseat` and `/plugin install cq@ravenseat`. Your queue data is not touched.

## 0.6.0 (2026-11-02)

**Intake triage, a base gate and a push threshold.**

### Added
- Intake triage, a base gate (`--force-red-base`, logged) and a push threshold (`cq push-check`).

## 0.5.0 (2026-11-02)

**Owner questions with choices, lite mode, cost per task and load-aware parallelism.**

### Added
- Owner questions with choices, a done command (`done_when`) and a fix-round cap (`maxFixRounds`, 3).
- Lite mode (`"mode": "lite"`, `cq mode`), `cq doctor`, `cq finding` and a model per agent (`models`).
- Cost: cost per task, USD per merged change, calibrated estimates and `cq calibrate`.
- Load-aware parallelism (`loadGuard.adaptive`), plus gate and compaction rows and the `fixes` field.

### Changed
- Hooks run in exec form (needs `node` on PATH).
- The load guard is on by default (10 % free memory, off on macOS), and the 400k block in other chats is opt-in.

### After you update
- Hooks need `node` on PATH, and the load guard is on (10 % free memory, off on macOS).

## 0.4.1 (2026-10-31)

**`cq help` in groups, editing on the board with Undo, and several surfaces off by default.**

### Added
- `cq help` in groups, `cq forecast`, opt-in auto-accept of proposals, and module switches (`features`).
- Board: cancel, decline and edit with Undo, and a first-run card.

### Changed
- Off by default: cloud, follow-up entries and the Legal, Launch and Documents surfaces.
- Silent tracks and blocker reasons (`limits.silentMin`, `cq block`), and the mascot hides without a password.

### After you update
- Cloud, follow-up entries and the Legal, Launch and Documents surfaces are off; turn them on under `features`.

## 0.4.0 (2026-10-31)

**Helper agents, `cq gates --precheck` and a counter-evidence step in every reviewer.**

### Added
- Helper agents, including custom ones approved by hash (`cq helpers add`), with measurement per helper.
- `cq gates --precheck`, a counter-evidence step in every reviewer, and an update banner on the board.

### Changed
- The network and read guards cover reviewers and helper agents.

### After you update
- Update the plugin, run `cq setup --settings` once, and restart the session (or run `/agents`) so the new reviewer agents are picked up.

## 0.3.0 (2026-10-30)

**Fixes and features ported back from the queue in the project cq was split out of.**

### Added
- Status line, a two-part handover note, and adopting running tracks (`cq resume`).
- Migration blocks, a load guard, focus clean-up, follow-up entries and QA evidence.

### Fixed
- The board builds its lookups once, so 3,000 tasks draw in about 0.15 s, and two small display fixes.

### Hardened
- Merge, network and context guards for tracks, and data, not instructions, in every agent file.

### After you update
- Update the plugin, then run `cq setup --settings` once to get the new hooks and the status line.

## 0.2.1 (2026-10-29)

**Setup's hook paths work.**

### Fixed
- The hook-path regex in `setup.mjs` works.
