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
// "Base branch" below is config().baseBranch (the integration branch everything is merged into), and the queue branches are named
// <branchPrefix><id> (default queue/<id>).
//
// Basics:
//   node scripts/orchestrator/queue.mjs init [--next-migr <n>] [--max-concurrent 5] [--max-dplus 2] [--max-per-domain 7]
//        (creates the data folder and an empty queue with defaultLimits and the example project "example"; never touches an
//         existing queue. --next-migr only when the migration flow is enabled)
//   node scripts/orchestrator/queue.mjs init --lite|--full
//        (also writes "mode" into queue.config.json, for an existing queue too. A fresh init without a flag writes
//         "lite" when the config has no mode of its own; lite gets the project "tasks" (prefix T-). lib/liteMode.js.
//         --lite on an existing project that runs in full is the switch below and needs --i-understand --by owner)
//   node scripts/orchestrator/queue.mjs mode [lite|full] [--i-understand --by owner]   (show the mode, or write it into
//        queue.config.json; full to lite weakens a guard, so it needs the owner flags, cli/settings.mjs guardWeakening)
//   node scripts/orchestrator/queue.mjs add "<title>" [--mission "<text or path>"] [--priority 1-10] [--files a,b] [--depends a,b]
//        [--id <id>] [--by "<who>"]   (lite mode only: one task from a title; id T-001..., class K, value 5 or
//         --priority, 30 min, the mission = the title. No small-task guard or batch queue in lite)
//   node scripts/orchestrator/queue.mjs add --file task.json        (one object, a list, or { "tasks": [...],
//                                                                  "question": { "<id>": { type, text, ... } } })
//   node scripts/orchestrator/queue.mjs add --json '{"id":"A-1",...}' [--approved] [--answer-json]
//        A dead task link, an anchor without a heading or a gitignored source gives ONE `WARNING: task links` line;
//        the task is added anyway (links.addWarn, cli/taskLinksCheck.mjs). --answer-json: one JSON line instead of
//        the text ({ ok, added, autoAccepted, linkProblems }); edit --answer-json carries linkProblems too.
//        Status: "proposed" when added_by is an agent (a track/task id, reviewer or investigation agent), otherwise
//        "waiting". --approved (only orchestrator/the owner, e.g. a serious finding from review) gives waiting.
//        --accept "<criterion>" (repeatable, one task only): its acceptance criteria (field acceptance), copied into
//        the mission and checked one by one by reviewer-gap.
//        --description "<text>" (one task only): its short human summary (field description), shown by the board
//        panel and info, never in the mission. Over 320 characters: one WARNING line, saved anyway.
//        --risk-first "<assumption>" (one task only): its riskiest assumption (field risk_first, lib/riskFirst.js); the
//        mission tells the track to test it first and stop with PARTIAL if it fails. Locked after the start.
//   node scripts/orchestrator/queue.mjs approve <id> [...] [--by "<who>"]   (proposed -> waiting; --by is kept as approved_by)
//   node scripts/orchestrator/queue.mjs proposals [auto [on|off] [--classes K,U] [--max-estimate <min|none>]
//        [--max-value <1-10|none>]]   (auto-accept of agent proposals by the owner's rules, default off; applied by add
//         and orchestrator pulse; never D/D+, waiting_on, legal/owner labels, open legal points or protected paths;
//         on from off weakens a guard: it needs --i-understand --by owner, cli/settings.mjs guardWeakening)
//   node scripts/orchestrator/queue.mjs proposals log [--json]       (what was auto-accepted, newest first)
//   node scripts/orchestrator/queue.mjs proposals undo <id>          (back to proposed when it has not been started)
//   node scripts/orchestrator/queue.mjs forecast [--project <pid>] [--days 28] [--json]   (Monte Carlo: when the
//                                                                  remaining tasks (the focus stages, otherwise all open)
//                                                                  are done at 50/85/95 %, from the daily throughput)
//   node scripts/orchestrator/queue.mjs schedule [--json] [--next <n>]   (read-only: plays the queue forward with the
//                                                                  same ranking and limits as next/fill; per focus step
//                                                                  the expected end, the next tasks, rough per task;
//                                                                  lib/queueSchedule.js. Exit 2 on a usage error)
//   node scripts/orchestrator/queue.mjs show                           (short: active ones, startable now and counts)
//   node scripts/orchestrator/queue.mjs show <id>                      (one task, the same as info <id>)
//   node scripts/orchestrator/queue.mjs show --full [--all]           (table: status, class, estimate, priority, blocker;
//                                                                  the proposals separately at the bottom; --all/--grouped/
//                                                                  --project also give the full one)
//   node scripts/orchestrator/queue.mjs next                         (what can start now, without changing anything; exit 4 when
//                                                                  the daily budget is used up, exit 5 during the night pause,
//                                                                  exit 7 when the machine is full)
//   node scripts/orchestrator/queue.mjs start <id> [--agent <name>] [--force]   (marks running, assigns branch and, if any,
//                                                                  migration block; --force = the owner wants it first,
//                                                                  also overrides the daily budget, the night pause and
//                                                                  the load guard; with --scratchpad it also writes
//                                                                  prompt-<id>.md and the SAME turn agent line, as
//                                                                  fill --ids does)
//   node scripts/orchestrator/queue.mjs set <id> <proposed|waiting|running|review|done|cancelled> [--remark "..."]
//   node scripts/orchestrator/queue.mjs edit <id> --json '{"value":8,"priority_bonus":50}' [--by "..."] [--answer-json]
//        (logged in the changelog, so `undo` rolls it back; --answer-json: the answer as JSON with the changelog no.)
//   node scripts/orchestrator/queue.mjs edit <id> --files a,b [--by owner]   (replaces the files the task owns; "" empties the
//        list. Locked after the start, like done_when: only --by owner or the board then. An edit that changes nothing is an error.)
//   node scripts/orchestrator/queue.mjs edit <id> --add-files a,b [--by owner]   (adds, never removes; a track adds free files to its own task after the start, lib/ownedFilesAdd.js)
//   node scripts/orchestrator/queue.mjs edit <id> --accept "<criterion>" [--accept "..."]   (replaces the acceptance
//        criteria; null in --json removes them. done_when and acceptance are LOCKED once the task has started: only
//        --by owner (or the board, theBoard) changes them then, and never from inside a track worktree (the cwd on a
//        queue/<id> branch), whatever --by says; undo follows the same rule. lib/doneCheck.js doneLockError)
//   node scripts/orchestrator/queue.mjs cancel <id> [--remark "..."] [--keep] [--by "..."] [--expect-changed <iso>] [--json]
//        (a waiting (also on hold or batched) or proposed task -> cancelled, the same result as set <id> cancelled
//         --remark, but logged in the changelog so `undo` puts it back. Declining a proposal is cancel with the
//         remark "declined: <reason>". Running, picked and review tasks are refused: use set <id> cancelled.
//         --keep: the no also becomes a proposed "Not building" entry in the catalog, roadmap 0f.)
//   node scripts/orchestrator/queue.mjs state                      (exit 3 when the queue is empty of work, also when
//                                                                  the daily budget or the night pause stops new tasks;
//                                                                  the field stop says which)
//   node scripts/orchestrator/queue.mjs trackFile <id> [...] --out <file> (track blocks in make-mission.mjs format; running or picked)
//   node scripts/orchestrator/queue.mjs pulse-check [--session "<name>"] [--scratchpad <dir>] [--include-owner]
//                                      [--until <HH:MM|ISO> [--max-ticks <n>]]
//        (--until, for an away loop (FL-5): once the time has passed, --max-ticks is passed or the owner came back, it
//         prints only "LOOP END: <why>. Stop the recurring check." and the session deletes the loop; ticks are kept in
//         away-loop.json. Otherwise: the pulse in one read-only call, for a repeated or scheduled pulse: exactly SILENT (exit 0) when nothing needs
//         the orchestrator, otherwise ACTION: <n> (exit 13) and one line per item with the exact next command: RECEIVE (a
//         delivered track), NO AGENT and SILENT (the same checks and silentMin as show), START (free slots and startable
//         tasks after the start guards), RUN (a wait-mode run that finished with nobody waiting), WIRING (open wiring
//         items on a merged task), and what only orchestrator pulse acts on: CLOUD (a cloud track finished, stopped or
//         with a tip not read yet), CONFLICTS (a predicted conflict not reported yet), AUTO-ACCEPT (proposals the
//         owner's rules would take), INSPECTION (a proposal the hourly scan would add). --include-owner adds FOR THE
//         OWNER: open questions and finished cloud tracks waiting on a yes, never ACTION. Writes only the orchestrator
//         marker; never starts, receives, merges, accepts or collects. Exit 2 on a usage error. cli/pulseCheck.mjs)
//   node scripts/orchestrator/queue.mjs rescue on [--every 5m] [--hours <n>] [--scratchpad <dir>] | off | status
//        (the rescue pulse: on prints the /loop line and the CronCreate prompt for docs/pulse-checklist.md, which end by pulse-check --until; it starts nothing. off: how to stop it. status: does it run. cli/rescuePulse.mjs)
//   node scripts/orchestrator/queue.mjs since [--window last-seen|24h|7d] [--json] [--mark] [--max <n>]
//        (what happened while you were away: Done, Stuck, Waiting on you and Spend, one line each, and the latest events
//         with failures marked; the same numbers as the board's "Since you left" band (lib/awaySummary.js). The window is
//         since the seen mark (<dataFolder>/seen.json), 24 hours without one; --mark sets the mark to now after printing.
//         What waits on you is grouped (FL-3): Decide before build, You must do yourself, Before release, Small findings
//         to batch, Operations, numbered 1..n once with the [id] (report.groupQuestions false: one count line).
//         Read only without --mark. Exit 2 on a usage error. cli/since.mjs)
//
// Owner questions:
//   node scripts/orchestrator/queue.mjs resolve <question> [...] [--answer "..."] [--by "..."]   (the owner's answer has come: with
//                                                                  a timestamp in `resolutions`, the answer optional; with
//                                                                  --answer every task waiting on the question gets
//                                                                  the addition "OWNER_ANSWER <id> (<date>): <answer>" in
//                                                                  the mission, once)
//   node scripts/orchestrator/queue.mjs resolve <question> --choice <n|text> [--answer "note"] [--by "..."]   (picks one of
//                                                                  the question's choices, by number from 1 or by its text;
//                                                                  the answer stored is the choice's text, plus
//                                                                  " (note: ...)" when --answer is given; one question only)
//   resolve ... --early   (answers a checkpoint question, CP-<plan>, before its stage tasks are done; without it resolve
//                         refuses one that is still hidden. Adjust and Stop park the tasks waiting on it, lib/checkpoint.js)
//   resolve ... --keep   (with --answer or --choice: also writes the answer as a proposed design choice in the catalog,
//                         catalog.captureAnswers; never accepted, the owner runs `catalog accept` later)
//   `waiting_on` takes ONLY registered question ids (letters, digits, ".", "_", "-", at most 40 chars, no
//   whitespace) with text and type in `question`. add and edit REJECT (all or nothing) a new id that is not
//   registered, unless the add file registers it in { tasks, question }; free text is stopped. edit-many and the board
//   cannot edit waiting_on. fill, show and state (the field resolveWaits) report loose waits: free text,
//   unregistered, or an answered question that still blocks.
//   node scripts/orchestrator/queue.mjs resolutions [--unlogged]       (the answers with time; --unlogged: not yet entered in
//                                                                  the decision log)
//   node scripts/orchestrator/queue.mjs resolutions --mark-logged <question> [...]   (the orchestrator has entered them)
//   node scripts/orchestrator/queue.mjs question                      (the owner questions: text, type, open or resolved)
//   node scripts/orchestrator/queue.mjs decide [--json] [--max N] [--today]   (the decision overview, read-only: everything
//                                                                  waiting on the owner (questions, QA, proposed, stuck work)
//                                                                  as one list, most impact first (what the answer unlocks,
//                                                                  focus stage 1 first), each option with its exact ravenseat
//                                                                  command (--by owner, the same commands the board runs);
//                                                                  --today: what was decided today. The /ravenseat:decide skill
//                                                                  walks it; lib/queueDecisions.js, cli/decide.mjs)
//   node scripts/orchestrator/queue.mjs decide --apply-recommended --ids <id,...> [--except <id,...>] [--partial]
//                                                                  (the owner's bulk answer "as recommended": runs each id's
//                                                                  recommended command as printed above; refuses an id with no
//                                                                  recommendation, applies the rest only with --partial;
//                                                                  --ids also takes the numbers of the list decide printed
//                                                                  last: 1-5,7, all, "all except 4", "explain 2")
//   node scripts/orchestrator/queue.mjs board-setting [cloud on|off | blocked on|off]   (the board's own switches: without
//                                                                  arguments both values; cloud on|off shows or hides the
//                                                                  Cloud tab, queue.json board.showCloud; blocked on|off
//                                                                  shows or hides the Blocked column, queue.json
//                                                                  board.blockedColumn, default hidden; cli/board.mjs)
//   node scripts/orchestrator/queue.mjs wait [--debounce <s>] [--timeout <h>] [--since <log-nr>] [--check-min <n>]   (blocks until the owner
//                                                                  acts: resolve, approve, qa ok/fail, add, or an edit by owner/
//                                                                  theBoard after the start point; then waits --debounce (30 s)
//                                                                  for more and prints OWNER ACTED: <action> <ids>; ... (ids
//                                                                  only), exit 0. TIMEOUT, nothing changed after --timeout (8 h), exit 0. Every --check-min (5) min it runs the track checks: TRACKS NEED A LOOK, exit 11. One
//                                                                  at a time (ALREADY WAITING, exit 0); started with
//                                                                  run_in_background by the orchestrator loop; cli/wait.mjs)
//   node scripts/orchestrator/queue.mjs wait --pulse [--check-min <n>] [--scratchpad <dir>]   (the event pulse: every --check-min (5) min a read-only pulse; exits 0 only on RECEIVE, RUN, REVIEWERS, QUESTION, STUCK, NO AGENT or SILENT, printing PULSE ACTION: <n>, the items and run: ravenseat pulse-check; cli/wait.mjs)
//   node scripts/orchestrator/queue.mjs question <id> --text "..." [--type question|condition|lawyer|owner-task]
//        [--recommendation "..."] [--context "..."] [--source "..."]      (sets one; fields not given are kept; --context
//                                                                  is the background: why it is asked, shown under the
//                                                                  recommendation on the board)
//        [--choice "..." --choice "..." (2-4) | --no-choices]           (answer options: each at most 60 characters, no
//                                                                  duplicates; kept in the written order, so the number
//                                                                  is the --choice number; let --recommendation be the
//                                                                  exact text of one to mark it)
//        [--category <key>] [--if-yes "..."] [--if-no "..."]            (the card: a NEW plain question must have
//                                                                  --category (ask-catalog/categories.json), --context
//                                                                  (at most 600), --if-yes and --if-no (at most 300 each,
//                                                                  not the same) and --recommendation (one of the
//                                                                  choices); condition, lawyer and owner-task need none)
//   node scripts/orchestrator/queue.mjs question --file <json>         ({ "<id>": { type, text, category, context, if_yes, if_no,
//                                                                  recommendation, source?, choices? } }; all or nothing)
//
// Limits, capacity and guards:
//   node scripts/orchestrator/queue.mjs limit [<name> <val>]       (show or set limits: maxConcurrent, maxDPlus,
//                                                                  maxPerDomain, maxDb (integer >= 0; maxDPlus at most
//                                                                  maxConcurrent), dailyBudget <usd|off>,
//                                                                  nightRun <on|off>, nightWindow <HH-HH>,
//                                                                  autocompact <on|off>, parallelThreshold <0-1>,
//                                                                  silentMin <minutes, 0 = off>,
//                                                                  noAgentMin <minutes, 0 = off>)
//                                                                  a slot limit below the use now is refused; --below-use sets it on purpose
//   node scripts/orchestrator/queue.mjs compact [auto|manual]        (show or set the compaction mode for
//                                                                  the orchestrator session, limits.autocompact; prints which
//                                                                  /autocompact line the owner pastes in)
//   node scripts/orchestrator/queue.mjs capacity [--json]            (weeklyQuota: used since the last reset in
//                                                                  USD equivalent and tokens, estimated %, pace per day,
//                                                                  when the quota runs out, and how many concurrent tracks
//                                                                  last until the next reset; reset day,
//                                                                  clockTime and planName live in config().capacity)
//   node scripts/orchestrator/queue.mjs capacity --calibrate <percent> [--time <ISO>]   (the percentage Claude shows now, or
//                                                                  at --time: corrects the constant usd_per_100 in queue.json)
//   node scripts/orchestrator/queue.mjs capacity --mode notice|cap|off   (fill: only a notice (default), a cap on new tracks
//                                                                  that is overridden with fill --over-quota, or off)
//   node scripts/orchestrator/queue.mjs capacity --set <usd_per_100>   (set the constant directly)
//   node scripts/orchestrator/queue.mjs capacity --calibrate auto   (the 7-day percentage the status line saw last,
//                                                                  <dataFolder>/rate-limits.json; refused when it is
//                                                                  older than 1 h or from another quota week)
//   node scripts/orchestrator/queue.mjs capacity --cloud-credit <left_usd> [--total <usd>] [--expires <ISO>]
//                                                                  (a separate pot for cloud sessions, set by hand)
//
// Low parallelism (the logic is in lib/queueDiagnose.js): when the queue runs on fewer agents than limits.parallelThreshold (default
// 0.7) of maxConcurrent, `fill` (after the lines about what is started; the newly started count), `receive` and
// `orchestrator pulse` print a short paragraph "LOW PARALLELISM: ...", and `state` has the field `parallel`. Above the threshold
// nothing is printed. The finding types: depends-on-cancelled, depends-on-unknown, dragged-with-paused, lose-waiting,
// waiting-on-resolved (cleanup, only in diagnose) and bottleneck. The diagnosis never fixes anything itself; each finding is "simple"
// (mechanical and unambiguous: a finished command the orchestrator runs) or "complex" (an option with a recommendation to the owner).
//   node scripts/orchestrator/queue.mjs diagnose [--json]             (the whole diagnosis regardless of parallelism; read-only)
//   node scripts/orchestrator/queue.mjs conflicts [--json] [--budget-ms <n>] [--max-checks <n>]   (read-only: each running,
//        picked or review track tip against baseBranch and against the other tips with git merge-tree --write-tree
//        (git >= 2.38; older git: changed-file overlap, with a note), cached per sha pair in <dataFolder>/conflict-predict.json,
//        and a suggested merge order. `orchestrator pulse` prints the same PREDICTED CONFLICT / CONFLICTS WITH BASE lines.
//        lib/conflictPredict.js)
//   node scripts/orchestrator/queue.mjs doctor [--json] [--fix]       (health check, OK/WARN/FAIL with a fix hint each, read only;
//                                                                  --fix first writes the project's .gitignore from the
//                                                                  settings (data folder or share pattern, private paths):
//                                                                  node and the node the hooks find on PATH, the hooks file and
//                                                                  its scripts, queue.config.json keys and types, the state
//                                                                  files, a stale lock, half-deleted worktree folders and git
//                                                                  worktrees without a folder, branches of finished tasks,
//                                                                  CI cost and the safety baseline (secret files, gates, CI,
//                                                                  lockfiles, productionBranch, large files; offline);
//                                                                  exit 1 on any FAIL; cli/doctor.mjs)
//   node scripts/orchestrator/queue.mjs update [check | dismiss [<version>]]   (the update notice, cli/update.mjs: without a word
//                                                                  what is known (installed, the newest seen, dismissed);
//                                                                  dismiss hides the "ravenseat X is out" line in show and
//                                                                  doctor and the board's banner for that version (default:
//                                                                  the newest known) until a newer one is out. show and
//                                                                  doctor print the line; updates.check false turns it off;
//                                                                  check asks GitHub now, past the 24-hour cache, and prints
//                                                                  the update steps for this install)
//   node scripts/orchestrator/queue.mjs pin-local [--dir .ravenseat] [--refresh] [--yes]   (a pinned copy of the running
//                                                                  plugin in <dir>/plugin without its tests, a marketplace
//                                                                  named ravenseat-<folder>, and the claude plugin commands to
//                                                                  run; --yes adds /<dir>/ to .git/info/exclude, --refresh
//                                                                  replaces the copy. cli/pinLocal.mjs)
//   node scripts/orchestrator/queue.mjs instructions [--json] [--plan]   (read-only: what Claude Code loads as instructions at
//                                                                  the start of every session, track and subagent, per file and
//                                                                  per scope (project, ~/.claude, Ravenseat), the files loaded on
//                                                                  demand, a suggestion per section and duplicate lines. --plan
//                                                                  saves it as instructions-plan.md in the data folder; it never
//                                                                  writes CLAUDE.md or .claude/. cli/instructions.mjs)
//   node scripts/orchestrator/queue.mjs machine [--measure]           (cores, memory, free memory now and a suggested maxConcurrent,
//                                                                  an estimate that changes nothing. --measure, started by
//                                                                  you, refused while a track runs: gates --quick once (when
//                                                                  set) and gates --full once, then the times, the lowest free
//                                                                  memory and a suggestion for this project; cli/machine.mjs)
//   node scripts/orchestrator/queue.mjs heavy -- <command>            (runs a heavy command, such as npm test or vitest, in a slot
//                                                                  of the machine queue shared by every worktree and project,
//                                                                  so parallel tracks take turns; waits for a free slot, gives
//                                                                  the command's exit code back. Without the queue it just
//                                                                  runs. cli/heavy.mjs)
//   node scripts/orchestrator/queue.mjs test <id> <files...>          (runs tests.runFiles on the named test files in the task's worktree, in a heavy slot; refuses a file outside it; cli/testRun.mjs)
//   node scripts/orchestrator/queue.mjs issues list [--label <name>] [--limit <n>] [--json]   (GitHub only, read only, on
//                                                                  command: the origin repo's open issues through gh, and
//                                                                  where an import would put each; writes nothing)
//   node scripts/orchestrator/queue.mjs issues import <n> [...] [--as task|plan] [--project <pid>] [--dry] [--json]
//        (proposes each issue: a plan in the Inbox by default, or a proposed task (--as task, or issues.labelMap), both
//         with the link issue { repo, number }; the title is kept as reporter text, the body is never stored, an issue
//         that claims owner approval gets a SUSPICIOUS CONTENT line; nothing starts until the owner approves. Main
//         session only. gh missing or not signed in: one line, exit 1, nothing written. cli/issues.mjs)
//   node scripts/orchestrator/queue.mjs issues report [--post] [--json]
//        (after a push, with issues.onPush comment or close (off by default): the fixed comment for each done task with
//         an issue link whose merge commit is on <remote>/<baseBranch>; without --post a preview only. --post posts
//         exactly that preview after your yes (the approval dialog), once per task. cli/ghWrite.mjs)
//   node scripts/orchestrator/queue.mjs pr [--post] [--json]
//        (one draft pull request for the batch: the local branch ravenseat/batch-<date> (must match push.allowBranches)
//         at the base tip, the push for the main session to run through the push guard, then --post opens the draft
//         with a fixed body after your yes. Never per track. push.pr "draft" makes push-check point here. cli/ghWrite.mjs)
//   node scripts/orchestrator/queue.mjs release-notes [<from-tag>] [--save] [--json] [--github --tag <name> [--post]]
//        (a draft grouped Added / Changed / Fixed / Hardened from the merged tasks since the tag (the newest by default);
//         local, no network; --save writes it under the data folder. --github previews a DRAFT release for --tag, --post
//         creates it after your yes; never published. cli/ghWrite.mjs)
//
// The orchestrator's routine as a script and the cost per task (the pure logic is in lib/queueLogic.js):
//   node scripts/orchestrator/queue.mjs fill --scratchpad <folder> [--max N] [--ids <id …>] [--over-quota] [--over-load] [--local-only]
//        (next -> start -> trackFile -> make-queue-common -> make-mission in one call. Writes <folder>/prompt-<id>.md and
//         <folder>/queue-fill.json { time, head, track: [{ id, class, subagent_type, model, prompt, message, branch,
//         migr_block, new, warning }] } (subagent_type, model and message are the Claude adapter's, lib/clients/claude;
//         model null = the agent file's; new false = was already running; warning = changed outside the queue), and
//         one line + the agent message per track. Saves head_start (HEAD on baseBranch, --wave-base for merge-track) and scratchpad
//         on the task. --ids: only these; one that is already running only gets new prompt files (after an error).
//         QUEUE_SCRATCHPAD can replace --scratchpad. Without --ids, fill prints a quota line when the forecast
//         empties weeklyQuota before the reset; with capacity --mode cap at most that many new ones start, and --over-quota
//         overrides. The load guard (exit 7, the machine is full) stops new starts; --over-load overrides. The usage
//         limit (exit 12, lib/usageLimit.js) stops new starts and resume until the reset; limit usageLimit clear lifts it.
//         Intake triage (lib/queueTriage.js): a task added or last edited triage.minAgeDays (3) ago or more, or added by an
//         agent, is not started without a verdict; other tasks take its slot, and fill writes <folder>/triage-<id>.md and
//         puts the `triage` helper in the same-turn block for the first triage.maxPerFill (3) of them. --ids refuses such
//         a task; start --force on the owner's word overrides.)
//   node scripts/orchestrator/queue.mjs fill --only-rounds --scratchpad <folder>   (FR-46: only the agent lines of prepared rounds no agent took, from their prompt files; selects and starts nothing new)
//   node scripts/orchestrator/queue.mjs receive <id> [--scratchpad <folder>] [--result "RESULT …"] [--force]
//                                                 [--done-cwd <folder>] [--full-review]
//        (the track has delivered: status review, and the review package as PLAIN FILES in <folder>/rev-<id>/: 00-package.md
//         (resultLine, changed DB objects if any, diff statistics), diff.patch, files/ (changed files in full version
//         from the branch), trackReply.md (the track's last answer from the transcript), trackReport.md and handover.md (from
//         <folder>/<id>/), mission.md (the prompt file), and reviewer-<type>.md (the short prompt) per reviewer: the fixed
//         ones by class (config().reviewers) and the helper agents that are on and hit (lib/queueHelpers.js).
//         Saves the RESULT line. Does NOT merge; prints the merge command. The track's own gate runs (RESULT gates=) are
//         informational: receive runs the quick gates itself on the delivered tip (gates.mjs --evidence) and saves the
//         task field gate_check (red: the blocker gate-red and a fix round). A batch push needs ravenseat gates --full run in the
//         main checkout on the base tip with no uncommitted changes (ravenseat push-check reads that gate evidence).
//         The secret scan (secretScan.atReceive): the track's own commits (<baseBranch>..<branch>) with the push check's
//         patterns; a hit opens the blocker secret-found (file:line and rule, never the value) and merge refuses until a
//         clean receive, `unblock` or `merge --allow-secret` (logged "secret-overridden"). An incomplete scan only warns.
//         Adoption: the report is the newest in <folder>/<id>/ or a fix round <folder>/<id>-r<N>/, in the orchestrator's
//         and the task's scratchpad; saves report_received.
//         Done command (task field done_when, lib/doneCheck.js): run first in the worktree that has the branch checked
//         out (--done-cwd overrides), with config().doneCheck.timeoutSec. Red: no reviewers, the blocker gate-red, only
//         the output tail in <folder>/done-<id>.md, and resume --reason fix is run (exit 1; exit 8 at the fix-round cap).
//         Delta review (lib/deltaReview.js): after a fix round, diff.patch and files/ hold only the commits since the last
//         package (review_sha), with previous-findings.md and diff-full.patch; the reviewers are chosen from the whole
//         diff as before. --full-review gives the whole package.)
//   node scripts/orchestrator/queue.mjs deliveries [--json]
//        (adoption: active tasks with a track-result.md that has not been received: first line RESULT status=DONE|PARTIAL and
//         newer than the start, the delivery and the last receive. `orchestrator pulse` prints the new ones every round (and
//         remembers them in report_seen), so a new session that has adopted the tracks sees the delivery without
//         <task-notification>.)
//   node scripts/orchestrator/queue.mjs attempt list <id> [--json]   (the task's attempts, lib/logic/attempt.js: reserved, running or
//                                                 ended, derived from the agents' start and stop rows in the time log;
//                                                 a reservation past attempts.reservationTtlMin reads as expired)
//   node scripts/orchestrator/queue.mjs attempt close <id> --outcome <delivered|failed|interrupted|abandoned> [--by "..."]
//        (a running attempt blocks a new one, so close it when its agent is gone. For Claude the guard is best effort; the
//         cases are at the top of lib/logic/attempt.js. Refused inside a track worktree; logged, so ravenseat undo takes it back.)
//   node scripts/orchestrator/queue.mjs wiring <id> [--json]       (the task's wiring items, lib/wiringItems.js: receive
//                                                                  records each `WIRE <file> | <what>` line of the track's
//                                                                  report as an open item W1, W2, ...; set done and the
//                                                                  done step of merge refuse while one is open, unless
//                                                                  wiring.stop is false)
//   node scripts/orchestrator/queue.mjs wiring <id> <item> --commit <sha> | --reject "<reason>" [--by "..."]
//        (closes one: --commit needs a commit in baseBranch that changes the item's file, --reject a non-empty reason;
//         both kept on the item with the time. Refused inside a track worktree; logged, so ravenseat undo takes it back.)
//   node scripts/orchestrator/queue.mjs review-item <id> [--json]  (the task's review items, lib/reviewItems.js: merge and
//                                                                  resume --reason fix record each FINDING line of the
//                                                                  reviewers as an item <reviewer>#<round>:<code>; set done
//                                                                  and the done step of merge refuse while one is open,
//                                                                  unless reviewItems.stop is false; off in lite mode)
//   node scripts/orchestrator/queue.mjs review-item <id> <item> --commit <sha> | --task <id> | --batch
//        | --reject <false-positive|pre-existing|duplicate|wont-fix> --note "<one sentence>" [--by "..."]
//        (closes one: fixed in a commit in baseBranch that changes the item's file, placed in an unfinished task or in the
//         review-rest batch task, or rejected. mechanical and before-merge take only --commit or --reject. Each close
//         writes a finding log row with the disposition. Refused inside a track worktree; logged, so undo takes it back.)
//        A fix in another file closes it with evidence: a docs change for a finding that asks for docs, a file the
//        finding text names, or the key in the commit message; otherwise --fixed-elsewhere "<one line why>" (logged as
//        fixed, never rejected). Without any of these the plain refusal stays.
//   node scripts/orchestrator/queue.mjs review-item <id> --defer-all-L   (every open deferrable LOW into one batch task)
//   node scripts/orchestrator/queue.mjs review-item <id> --round <n> --commit <sha>
//        (every open item of review round n that the commit fixed, one line each, the same checks as --commit; the ones
//         it cannot close are named and stay open)
//   node scripts/orchestrator/queue.mjs review-item <id> --map "<item>=<task>|batch|fixed:<sha>,..."
//        (many items placed in one call: a task id as --task, batch as --batch, fixed:<sha> as --commit. All or
//         nothing: an unknown item or task, or an item the target does not allow, changes nothing)
//   node scripts/orchestrator/queue.mjs resume <id> [--reason fix|context] [--round N] [--findings-file <file>]
//                                                [--from <reviewer,...>] [--answer "<text>"] [--new-agent] [--scratchpad <folder>]
//        (--answer: the owner's answer to what the track asked; first in the brief, and kept as an addition to the mission.)
//        (a running attempt is refused, unless its agent is gone (the GONE line: quiet for limits.silentMin and its session
//         ended or replaced): then resume ends it (interrupted) and, with resume.saveUncommitted (on), first commits the
//         agent's uncommitted work in its worktree as one WIP commit on the branch, naming how many files.)
//        (--from: the reviewer types whose findings caused the fix round, saved in `resumed[].from` and the fixRound
//         row; the reviewer hit rate in ravenseat cost and the board's Flow box counts them.)
//        (fix-round cap: at max_fix_rounds (task) or config().maxFixRounds (default 3) fix rounds, --reason fix registers
//         the owner question <id>.fixcap<N>, puts it in waiting_on, opens the blocker owner-question and exits 8; a resolved
//         question allows exactly one more round. A red done command's tail goes into the fix brief.)
//        (adoption: prompt-<id>-r<N>.md for a NEW agent on the same branch, fix round (default) or continuation after the
//         context guard: the same template as fill, with prepare-track --continue, the paths to track-result.md, handover.md,
//         the review package and the findings, and the original mission (a fix round: the ownership and a pointer to
//         <folder>/mission-<id>.md instead of the text). N is the next free round. Not `continue`, which takes tasks off hold.)
//        (continuation first, lib/fixRound.js: for --reason fix, when the agent that delivered is still addressable and was
//         last active within config().fixRound.continueWithinMin minutes, it prints CONTINUE, the fix brief
//         <folder>/fix-<id>-r<N>.md and the SendMessage line instead, and writes no prompt. --new-agent forces a new agent.)
//   node scripts/orchestrator/queue.mjs set <id> done [--findings "FINDINGS H=0 M=1 L=3 …"] [--result "…"] [--without-cost]
//        (measures the cost: the agents in the time log that belong to the task (the track label, fix rounds, and reviewers without
//         a label when their mission mentions the id), usage from the transcripts; saves cost {usd, tokens, turns,
//         agents} and findings {H, M, L, deferrable, reports} from the reviewers' FINDINGS lines or --findings (repeatable).
//         If the measurement fails, the task is set done anyway.)
//   node scripts/orchestrator/queue.mjs cost [--since 7d|24h|2026-10-01] [--max 10] [--json]   (first USD per merged change:
//                                                                  all measured cost in the time log for the window (default
//                                                                  28 days) / tasks that reached done (a fix task counts with
//                                                                  the task it fixes); then cost per task with all its runs
//                                                                  (track, fix rounds, continuations, reviewers and fix tasks
//                                                                  via fixes/qa_original: USD, tokens, runs), by cost; then
//                                                                  per class: n, median and sum USD, findings H/M/L; the last tasks)
//   node scripts/orchestrator/queue.mjs cost --reads [--since 7d] [--limit 15] [--json]   (only the files tracks most often read
//                                                                  WHOLE (a Read with no offset/limit/pages), across tracks,
//                                                                  from the subagent transcripts of the window: tracks, whole
//                                                                  and excerpt reads, size; candidates for a catalog excerpt or
//                                                                  a split; repo-relative, display only; lib/wholeReads.js)
//   node scripts/orchestrator/queue.mjs cost measure <id> [...] [--findings "..."]   (measures and saves again, e.g. older finished ones)
//   node scripts/orchestrator/queue.mjs stats comms [--days 7] [--transcript <path>] [--json]   (how the orchestrator writes
//                                                                  to the owner, per day, verdict first: closing length
//                                                                  median/p90/over 1000, recommendation in the first 20 %,
//                                                                  non-technical share (median, over 30 %), owner re-asks,
//                                                                  idle closings, "as recommended" share, the days the
//                                                                  transcript covers;
//                                                                  counts and lengths only, no text; the newest transcript
//                                                                  by default; read-only, lib/commsStats.js)
//   node scripts/orchestrator/queue.mjs stats prompts               (the main session's permission prompts of the last 7 days,
//                                                                  per hour of work, per tool and first word; lib/eventStatistics.js)
//   node scripts/orchestrator/queue.mjs calibrate [--days 28] [--min 5] [--json]   (per class: n, median actual/estimate
//                                                                  minutes and the suggested weight, median USD, the model's
//                                                                  USD and the cost factor; lib/costEstimate.js. The ~$ cost
//                                                                  estimates in show, next, fill, info and state use it;
//                                                                  the weights and the order are never changed by it)
//   node scripts/orchestrator/queue.mjs guidance [guided|quiet]     (one switch for advice about CI, gates and lockfiles, the
//                                                                  light review, triage and gate proposals; never a guard)
//   node scripts/orchestrator/queue.mjs controls [dismiss|restore]  (no CI config or no gates: dismiss stops the push question
//                                                                  for this project until something else goes missing; restore
//                                                                  brings it back; push-check and doctor keep the fact)
//   node scripts/orchestrator/queue.mjs helpers [--json]            (the helper agents: on/off, when they run, and the
//                                                                  measurement: runs, minutes, tokens, USD, share, findings)
//   node scripts/orchestrator/queue.mjs helpers on|off <agent>      (switches a helper in queue.json; wins over
//                                                                  helpers.<agent>.enabled in queue.config.json; a custom
//                                                                  helper only goes on when approved for its file as it is)
//   node scripts/orchestrator/queue.mjs helpers add <file.md> [--name <name>] [--classes K,U] [--labels a,b] [--paths p,q]
//        (a custom helper: copies the file to .claude/agents/<name>.md, registers it in queue.json as source custom with
//         path, sha256 and added_at, scans it, and leaves it OFF until it is reviewed and approved)
//   node scripts/orchestrator/queue.mjs helpers scan <agent> [--json]   (the machine scan, lib/helperScan.js: red/yellow/green)
//   node scripts/orchestrator/queue.mjs helpers approve <agent> [--by "<who>"] [--sha256 <hash>] [--force]
//        (binds the approval to the file's sha256; a red scan needs --force and the owner's explicit yes; --sha256 refuses
//         when the file is not the one that was read)
//   node scripts/orchestrator/queue.mjs helpers when <agent> [--classes ..] [--labels ..] [--paths ..] [--mostly-paths ..]
//        (the conditions of a custom helper; "none" clears a list)
//   node scripts/orchestrator/queue.mjs helpers remove <agent> [--delete-file]   (drops the registration; the copied
//                                                                  file is only deleted with --delete-file)
//   node scripts/orchestrator/queue.mjs triage                      (the tasks that need an intake triage verdict, and why)
//   node scripts/orchestrator/queue.mjs triage <id> --verdict ready|done|stale|adjust [--note "..."] [--by "..."]
//        (records the triage helper's answer. ready: the task can start. adjust: the note is added to the mission (bonus),
//         then it can start. done and stale (a note is required: the evidence file:line, or why): the owner question
//         triage-<id> with the choices Close as done|stale, Keep and start anyway, Rewrite, in waiting_on; never closed
//         without the owner. `resolve triage-<id> --choice <n>` then cancels, keeps or parks the task (Rewrite: edit the
//         mission, then continue). Off: helpers off triage; off in lite mode unless switched on.)
//   node scripts/orchestrator/queue.mjs triage <id> [--verdict ...] --plan ok|notes|ask [--plan-note "..."]
//        (records the plan review's PLANREVIEW line, lib/planReview.js: notes and ask add the note to the mission; ask
//         in block mode (planReview.mode) becomes the owner question planreview-<id>. A note without file:line counts as ok.)
//   node scripts/orchestrator/queue.mjs triage <id> --prompt [--scratchpad <folder>]   (writes triage-<id>.md again and
//                                                                  prints the agent line)
//   The transcripts: ~/.claude/projects/<repo-slug>/<session>/subagents/agent-<id>.jsonl (QUEUE_TRANSCRIPTS overrides).
//
// Fewer orchestrator turns: `fill` and `receive` end with "Start these in the SAME turn:" and one line per agent
// (subagent_type + message); start them in one turn. `receive` warns when the track's answer exceeds the report cap (about 1,500 chars).
//   node scripts/orchestrator/queue.mjs merge <id> [--without-migr-push] [--without-fill] [--scratchpad <folder>] [--force]
//        [--allow-guard] [--allow-partial] [--allow-focus] [--allow-secret] [--allow-unreviewed] [--allow-catalog] [--done-cwd <folder>] [--force-red-base] [--force-red-gate]
//        [--resume]
//   node scripts/orchestrator/queue.mjs merge --batch [<id> ...] [--plan] [--max <n>] [--resume [--skip <id>]]   (BM-2: several review-ready tasks, one full gate, ff-only; --resume finishes a cut-off batch, --skip <id> passes a landed task whose done step cannot run (BM-2b); lib/batchMerge.js)
//        (one merge at a time per repo: the lock <dataFolder>/.mergeLock with pid, host and start time; a held lock
//         refuses with the holder, a stale one (the pid is gone, or another host's after 6 h) is taken over. A merge, rebase,
//         cherry-pick or revert in progress in the main checkout (MERGE_HEAD and so on) refuses the merge with how to
//         finish or undo it. The track tip must be in baseBranch (git merge-base --is-ancestor) after the merge and before
//         done, otherwise nothing is marked; the merge commit is stored on the task as merge_commit. Every step is
//         recorded in <dataFolder>/merge-state-<id>.json; --resume (after Ctrl-C, a crash, a stop after the merge or a
//         conflict resolved and committed by hand) runs the steps after the merge that have not run: migration push,
//         gates, base gate, done, fill. lib/mergeLock.js.)
//        (--allow-partial on a PARTIAL delivery: every step but done; the task stays in review with a remark, keeps
//         delivered_partial, its branch and worktree, and `resume <id> --reason context` continues the rest.)
//        (with a done command: run again first unless the last green run was on the same branch tip; red = a fix round
//         as in receive, never a merge, exit 1 or 8.)
//        (after an approved review; run from Bash (merge-track calls sh), with a long timeout: the gates can take minutes. In one
//         call: merge-track.mjs <branch> --wave-base <head_start> -> the migration step (only when config().migrations is
//         enabled and the branch has migration files: the environment guard (environmentFile/allowedEnvironment) and the push guard are asked, then
//         migrations.pushCommand) -> gates.mjs --quick -> set <id> done (cost measurement) -> fill (unless
//         --without-fill). Stops at the first error with the step and an error excerpt; full log in <scratchpad>/merge-<id>.log.
//         Exit 0 ok, 1 stop, 4 the merge guard stopped it before the merge: the branch touches protected paths
//         (config().protectedPaths) the task does not own. Read the diff; then add the path to owned_files/shared_patch,
//         or run again with --allow-guard, which is passed on to merge-track.mjs and logged as "guard-overridden".
//         Exit 9: the base branch is red (the base gate, lib/baseHealth.js): before the merge (nothing done; only the
//         base fix task merges, --force-red-base overrides on the owner's word and is logged as "base-red-overridden"),
//         or after it when the base gate commands went red (the merge stays, a fix task <id>-BASE<n> is added).)
//   node scripts/orchestrator/queue.mjs base --recheck
//        (JAM-5: the base check on the current base tip now, as before a merge, and its verdict recorded: settles a red or
//         unverified verdict at an unchanged tip without a forced merge. The main checkout on the base tip and clean, the
//         merge lock held. The check diffs from the newest green ancestor in base-health.json (QUEUE_GATE_BASE), or runs
//         the delta proof when only tests and docs changed since. Exit 0 green or unverified, 9 red. cli/baseHealth.mjs)
//   node scripts/orchestrator/queue.mjs info <id> [--field <name>] [--json]   (short view; one field raw, also cost.usd;
//        shows the description, plan, sources with anchors and roles, and source)
//   node scripts/orchestrator/queue.mjs info <id> --history [--json]   (what happened with the task, oldest first, from
//        data that already exists; the same join as the board's History, lib/taskHistory.js)
//   node scripts/orchestrator/queue.mjs edit <id> --description "<text>"   (sets or replaces the short human summary;
//        "" removes it, as null in --json does. Over 320 characters: one WARNING line, saved anyway)
//   node scripts/orchestrator/queue.mjs edit <id> --risk-first "<assumption>"   (sets or replaces the riskiest assumption;
//        "" removes it. Locked after the start: only --by owner changes it then)
//   node scripts/orchestrator/queue.mjs ask <id> ["<question>"] [--bundle] [--json] [--max-chars <n>] [--out <file>]
//        [--scratchpad <dir>]   (a question about an earlier track without resuming its agent: a size-capped,
//         secret-redacted bundle of the mission, track-result.md, handover.md, the queue's notes and owner answers, the
//         commits and diffstat, and the transcript tail. Prints it with an answer instruction; --bundle writes it to
//         <scratchpad>/ask-<id>/bundle.md and prints the path, for /ravenseat:ask. Read-only. cli/ask.mjs, lib/askBundle.js)
//   node scripts/orchestrator/queue.mjs edit <id> --bonus "<text>"  (to the mission, in the track block from the next
//                                                                  trackFile/fill, and to the remarks, with a timestamp)
//   node scripts/orchestrator/queue.mjs activeOnes                        (running/picked/review: id, class, branch, migr_block,
//                                                                  head_start, age)
//   node scripts/orchestrator/queue.mjs next-migr [<n>]              (only with the migration flow: show or set; refuses
//                                                                  going backward and down into a used number: the highest
//                                                                  migration file or assigned block, and into a taken block)
//   node scripts/orchestrator/queue.mjs migr move <id> <block> [--scratchpad <folder>] [--force]
//         (only with the migration flow: moves the block (3470 or 3470-3479) in the queue and in the prompt files
//         ("Migration block:" line and mentions); refuses a taken block. start, fill and pick skip taken blocks by
//         themselves: a migration file, the block of a task that is not finished, or one named in an active prompt file.)
//   Test: QUEUE_MERGE_RUNNING=<module> injects the runner into merge (no real merge, push or gates).
//
// Silent tracks and blocker reasons (the logic is in lib/queueLogic.js, the activity measurement in lib/trackActivity.js):
//   SILENT: `show`, `state` (the field `silent`) and `orchestrator pulse` warn about a running track whose worktree
//   has the branch but that has shown no sign of life (commit, worktree or track folder mtime, time log or transcript)
//   for limits.silentMin minutes (default 20; `limit silentMin <n>`, 0 = off).
//   node scripts/orchestrator/queue.mjs block <id> <code> [--note "..."]   (opens a blocker reason; code: merge-conflict, merge-guard, merge-stopped,
//                                                                  gate-red, context, quota, owner-question, dependency,
//                                                                  no-agent, silent, other. One open per task; merge opens
//                                                                  merge-conflict/merge-guard/merge-stopped/gate-red when it stops there and closes
//                                                                  the open one after a successful merge)
//   node scripts/orchestrator/queue.mjs unblock <id>                  (closes the open blocker)
//   node scripts/orchestrator/queue.mjs checks [--json]             (what the project has for checking its code, read from its files,
//                                                                  and prioritized suggestions; cli/checks.mjs)
//   node scripts/orchestrator/queue.mjs checks show|plan|dismiss|restore <key>   (a suggestion's template; adds its investigation and
//                                                                  planning to the queue, a proposal without --approved; sets it aside)
//   node scripts/orchestrator/queue.mjs checks packs [--apply]      (review signal packs for the stack in the manifests; --apply writes
//                                                                  review.packs in queue.config.json; lib/reviewPacks.js)
//   node scripts/orchestrator/queue.mjs checks turn-on <key>        (a card for an opt-in check: its setting on; lib/optInChecks.js)
//   node scripts/orchestrator/queue.mjs checks build-gate <class>@<area>   (Build as gate: one proposed GATE task for a due class and
//                                                                  area of the finding log; lib/findingRepeats.js buildTask)
//   node scripts/orchestrator/queue.mjs checks quick-add <G-n>      (adds that gate guard's command at the end of gates.quick;
//                                                                  never removes one, never runs it; lib/quickGate.js)
//   node scripts/orchestrator/queue.mjs checks marker on|off        (the red dot on the Checks tab while a high suggestion is open)
//   node scripts/orchestrator/queue.mjs checks on|off               (the opt-out: the Checks tab, the overview, the setup suggestions)
//   node scripts/orchestrator/queue.mjs inspection [--json]         (the inspection queue: failures that repeat in the gates or CI become
//                                                                  one proposal to build a guard; cli/inspection.mjs, lib/inspection.js)
//   node scripts/orchestrator/queue.mjs inspection snooze <id> [--days 14]   (holds an entry until a date and cancels its proposal)
//   node scripts/orchestrator/queue.mjs guards [--json]             (the guard registry, a tracked file, with measures from the gate rows)
//   node scripts/orchestrator/queue.mjs guards add [--from-task <id>] --kind gate|instruction|review|none --title "..." --explain "..."
//        [--command "..."] [--against "<lesson>"] [--signature <id>]   (an entry in the registry file in this tree)
//   node scripts/orchestrator/queue.mjs guards retire <id>          (marks an entry retired; it stays in the file)
//   node scripts/orchestrator/queue.mjs guards fixture <id> <path>  (names a gate entry's red fixture; doctor checks it exists)
//   node scripts/orchestrator/queue.mjs guards prove <G-n> [--budget <s>] [--json]   (breaks a gate guard's code in a throwaway
//                                                                  copy of HEAD and records CATCHES, PARTIAL or BLIND; cli/checks.mjs)
//   node scripts/orchestrator/queue.mjs kickstart [--json]          (which controls the project has and one next step, in plain words;
//                                                                  read-only, works before init and without git)
//   node scripts/orchestrator/queue.mjs kickstart gates [--apply]   (the project's own checks as gates; --apply writes them to
//                                                                  queue.config.json, never over gates already set)
//   node scripts/orchestrator/queue.mjs kickstart add [gates|secrets|ci]   (proposes the next step, or the named one, as a task;
//                                                                  it starts only after approve; cli/kickstart.mjs)
//   node scripts/orchestrator/queue.mjs gate "<failure class>" [--from <task>] [--where <file:line>] [--detail "..."]
//                                                                  (a known bug that can happen again becomes a gate task: proposed,
//                                                                  or by gates.fromKnownBugs auto or off; cli/gate.mjs)
//   node scripts/orchestrator/queue.mjs gate list                   (the gate tasks and their status)
//   node scripts/orchestrator/queue.mjs tidy [--execute [--yes]] [--demo] [--json]   (merged worktrees and branches left
//                                                                  behind: lists every worktree git knows, wherever it
//                                                                  lives, merged or not, clean or not, locked, active task;
//                                                                  merged queue branches with no worktree; demo folders.
//                                                                  Read only by default. --execute removes only merged,
//                                                                  clean, unlocked worktrees no active task uses (links
//                                                                  first, then the folder, git worktree prune, git branch
//                                                                  -d) after y/N; no terminal and no --yes deletes nothing.
//                                                                  --demo --execute removes the demo folders. lib/tidy.js)
//   node scripts/orchestrator/queue.mjs store [--json]              (the data folder against the storage register: unknown
//                                                                  entries and tmp files crashed writes left. Reads only.
//                                                                  lib/store/, cli/store.mjs)
//   node scripts/orchestrator/queue.mjs store sweep --tmp [--dry] [--json]   (removes those orphaned tmp files; --dry lists
//                                                                  only. Refused from a track worktree)
//   node scripts/orchestrator/queue.mjs store journal drop <id>   (sets a failed store journal aside in .journal/failed/,
//                                                                  nothing deleted. Refused from a track worktree)
//   node scripts/orchestrator/queue.mjs unlock [--force --by owner]   (the queue lock: prints the holder; with both flags
//                                                                  releases it. Refused from a track worktree; the guard
//                                                                  denies it to queue agents. lib/queueLock.js)
//   node scripts/orchestrator/queue.mjs surface [accept --by owner]   (the git hooks and config that run code against the
//                                                                  accepted baseline: prints each difference; with accept
//                                                                  takes the current state. Refused from a track worktree;
//                                                                  the guard denies it to queue agents. lib/gitSurfaceBaseline.js)
//   node scripts/orchestrator/queue.mjs catalog init | show [<D-id>] | check | accept <D-id> --by owner   (the project catalog
//                                                                  in docs/queue/catalog/: stack, reuse and design choices.
//                                                                  init writes a draft, check exits 1 on an error, accept is
//                                                                  the owner's and refused from a track worktree. lib/catalog.js)
//   node scripts/orchestrator/queue.mjs catalog propose --title "..." --invariant "..." --paths "<glob>" [--supersedes <D-id>]
//                                                                  [--plan <PL-id>] [--why "..."]   (the next free D-id as
//                                                                  proposed, then check; refused from a track worktree)
//   node scripts/orchestrator/queue.mjs catalog propose --not-building --title "..." [--why "..."] [--keywords a,b]
//                                                                  [--revisit "..."] [--source "..."]   (a "Not building"
//                                                                  entry, roadmap 0f; its accept writes status not-building)
//   node scripts/orchestrator/queue.mjs catalog find <word...> | index   (find: search the code index, the reuse rows, the
//                                                                  design choices and the prefer lines, at most 10 lines;
//                                                                  index: build the code index of exports and @shared
//                                                                  blocks, cached by blob sha. lib/catalogIndex.js)
//   node scripts/orchestrator/queue.mjs catalog deps --audit [--dry] [--yes] [--anyway] [--json]   (the dependency audit:
//                                                                  asks api.osv.dev about the public packages in the
//                                                                  lockfiles, only on this command; --dry sends nothing, the
//                                                                  first real run needs --yes. Refused from a track worktree.
//                                                                  cli/depsAudit.mjs, lib/osv.js)
//   node scripts/orchestrator/queue.mjs owner-log <id> | owner-log accept <id> --by owner   (the owner rows a task relies on
//                                                                  that no ravenseat write recorded in the owner log; accept
//                                                                  confirms them as the owner's. Refused from a track worktree;
//                                                                  the guard denies it to queue agents. lib/ownerLog.js)
//   node scripts/orchestrator/queue.mjs settings [<category>] [--advanced] [--all] [--changed] [--json]   (every setting
//                                                                  from the registry by category, basic first; lite leaves
//                                                                  out the full-only rows and counts them. cli/settings.mjs)
//   node scripts/orchestrator/queue.mjs settings <key>|<key prefix>   (one setting in full with its explanation and what
//                                                                  it protects against, or the rows of a name space)
//   node scripts/orchestrator/queue.mjs settings set <key> <value> [--i-understand --by owner]   (writes one setting to
//                                                                  its file: queue.config.json keeps its form, queue.json
//                                                                  under the lock. A value that weakens a guard prints the
//                                                                  warning and exits 1 without both flags; with them it is
//                                                                  logged as setting-weakened. Refused from a track worktree;
//                                                                  the guard denies it to queue agents)
//   node scripts/orchestrator/queue.mjs share status [--json]       (whether the queue's own files are in git, the repo's
//                                                                  visibility (cached 24 h) and what git tracks in the data
//                                                                  folder. cli/share.mjs, lib/queueShare.js)
//   node scripts/orchestrator/queue.mjs share on [--include <file> ...] [--public-ok] [--yes]   (off by default: puts
//                                                                  queue.json and plans.json (or --include) in git as a
//                                                                  backup: <dataFolder>/* and !<dataFolder>/<file> in the
//                                                                  .gitignore. Explains first and changes nothing without
//                                                                  --yes; a public repo or one of unknown visibility also
//                                                                  needs --public-ok. The time log, missions, reports,
//                                                                  answers, locks and evidence can never be shared)
//   node scripts/orchestrator/queue.mjs share off                   (the whole data folder is private again; says which
//                                                                  files git still tracks)
//   node scripts/orchestrator/queue.mjs private list [--json]       (the project's private paths, privatePaths in
//                                                                  queue.config.json. cli/private.mjs, lib/privatePaths.js)
//   node scripts/orchestrator/queue.mjs private add <path> [--no-read]   (a folder (trailing /) or file: added to the
//                                                                  .gitignore, and the push and merge guard refuse a commit
//                                                                  that tracks it; --no-read: the queue's agents may not
//                                                                  read it either (never the main session))
//   node scripts/orchestrator/queue.mjs private remove <path>       (takes it out of the list; the .gitignore line stays)
//   node scripts/orchestrator/queue.mjs secrets clean [--dry-run] [--yes]   (removes the approved commands in
//                                                                  .claude/settings*.json that hold a key, after a copy in
//                                                                  <dataFolder>/secrets-backup/; --dry-run names file and
//                                                                  index only; never prints the rule. cli/secrets.mjs)
//   node scripts/orchestrator/queue.mjs secrets scan [--history [N] | --all-history] [--json]   (keys in every tracked
//                                                                  file and, with --history, the last N commits' added
//                                                                  lines; file:line, rule and a hash, never the value; saved
//                                                                  in <dataFolder>/secret-scan.json; exit 1 while one is open)
//   node scripts/orchestrator/queue.mjs secrets ignore|unignore <hash> [--note <text>]   (a false alarm by its hash)
//   node scripts/orchestrator/queue.mjs blockers [--days 7] [--json]   (per code: count and blocked time in the period,
//                                                                  top first)
//
// Project, feature, picking and visual QA:
//   node scripts/orchestrator/queue.mjs projects                    (per project: done/total, min left, active/picked,
//                                                                  QA, pause, the owner questions that block the most)
//   node scripts/orchestrator/queue.mjs project <pid> [--title ..] [--plan ..] [--prefix A- B- …] [--pause | --continue]
//        [--priority N] [--area <oid|none>] [--file-root <path …>] [--phase plan|none]
//        (creates or changes; --prefix replaces the list. --phase plan = exists in the planning work, no queue tasks
//         yet; removed automatically when add gives the project tasks)
//   node scripts/orchestrator/queue.mjs project <pid> --rename <new>   (moves the id everywhere: tasks' project, the
//        focus steps and the plan entries; refuses a taken id; one changelog entry, undo takes it back)
//   node scripts/orchestrator/queue.mjs project <pid> --delete   (only when the project has no tasks, or only cancelled
//        ones, and no focus step or plan entry names it; otherwise it refuses with the count)
//   node scripts/orchestrator/queue.mjs pause --drain [--reason "..."]   (IN-18: the queue-wide drain, stored in the
//        queue file: fill, next and start start nothing new (exit 15; start --force on the owner's word passes it);
//        receive, review, merge, fix rounds and continuations go on; pulse-check says "drained: nothing running" once)
//   node scripts/orchestrator/queue.mjs resume   (no id: lifts the drain; resume <id> is the fix round below)
//   node scripts/orchestrator/queue.mjs show [--all] [--project <pid>] [--grouped]   (--grouped: project → feature → tasks)
//   node scripts/orchestrator/queue.mjs pickable [--label visual] [--project <pid>] [--max-min N]
//   node scripts/orchestrator/queue.mjs pick <id> --by "<who>" [--force]   (a person/session does the task: own branch and, if any,
//                                                                  migration block; does not count against maxConcurrent/maxDPlus)
//   node scripts/orchestrator/queue.mjs deliver <id>                    (picked -> review; the orchestrator merges)
//   node scripts/orchestrator/queue.mjs release <id>                    (picked -> waiting; warns when the branch has commits)
//   node scripts/orchestrator/queue.mjs qa                            (QA list: finished with the label visual that are waiting)
//   node scripts/orchestrator/queue.mjs qa ok <id> [...] [--by "<who>"]   (owner only; --by is kept as qa_ok_by)
//   node scripts/orchestrator/queue.mjs qa deviation <id> "<text>" [--by]  (owner only; creates fixTask <id>-QA<n>; the board passes --by owner)
//   node scripts/orchestrator/queue.mjs qa evidence <id> <type>[=<ref>]  (the types are config().qa.evidenceTypes, default
//                                                                  screenshot|test|manual; receive otherwise reads the
//                                                                  EVIDENCE line in track-result.md)
//   node scripts/orchestrator/queue.mjs qa auto [--run] [<id...>]        (entries with auto evidence, default test: run
//                                                                  config().qa.autoCommand and close the green ones)
//   node scripts/orchestrator/queue.mjs edit-many --file <json> [--dry] [--expect-changed <iso>] [--json] [--by "..."]
//        ([{ id, project?, feature?, labels?, requires?, priority_bonus?, parked?, batched?, plan? }] or
//         { projects: {...}, tasks: [...] }; all or nothing. See bulk edit below.)
// Project for a task: an explicit `project`, otherwise the project with the LONGEST prefix that matches the id (equal
// length: the first in the register), otherwise "without-project". `next`/`start` skip paused projects (start
// --force overrides) and add the project's priority_bonus to the task's priority.
//
// Work outside the queue (the git reading is in lib/queueGit.js, the decisions in lib/queueLogic.js):
//   node scripts/orchestrator/queue.mjs external [--since <24h|3d|2026-09-30|sha>] [--all] [--max N] [--untracked] [--json]
//        (read-only: (a) commits on baseBranch that are not merges of queue branches and lack the trailer
//         "Queue: orchestrator", with files and the task ids they mention; (b) branches/worktrees outside the queue branches with commits
//         that are not in baseBranch; (c) uncommitted changes in the main tree; collisions with the owned files. The default window is what
//         has not been pushed.)
//   node scripts/orchestrator/queue.mjs external --id <id>             (only one task, since it was added)
//   node scripts/orchestrator/queue.mjs external accept <id> <sha>     (a pending task completed outside the queue -> done; never automatic)
//   node scripts/orchestrator/queue.mjs external add --name "<session or person>" --files <path ...> [--db <fn ...>] [--branch <g>]
//        (a row with status external that owns the files like a picked task; the same name again adds files)
//   node scripts/orchestrator/queue.mjs external done "<name>"      (the files are free again)
//   `next` and `start` skip tasks that own an uncommitted file in the main tree (start --force overrides);
//   `start`, `pick` and `trackFile` warn when the owned files have changed outside the queue since the task was added (the track file
//   gets the warning, so the track reads the diff). Push: scripts/orchestrator/push-check.mjs.
// Orchestrator marker (<dataFolder>/orchestrator.json, expires after 2 h without an update):
//   node scripts/orchestrator/queue.mjs orchestrator                    (is an orchestrator active?)
//   node scripts/orchestrator/queue.mjs orchestrator pulse [--session "<name>"]   (orchestrator, every loop round; start and set
//                                                                  do it themselves for the queue's own tasks; a NEW
//                                                                  --session name = new session (emergency rotation), resets
//                                                                  the wind-down; the usual path is compaction; also
//                                                                  prints NEW DELIVERY for track-result.md files that came since
//                                                                  the last pulse, see `deliveries`)
//   node scripts/orchestrator/queue.mjs orchestrator stop            (the loop is stopped or handed over; also removes
//                                                                  the wind-down flag)
//
// Cloud: K/U tasks without migrations and DB can run in a cloud session on claude.ai, on a normal subscription; a session counts against
// the plan's usage limits like other use. The cloud only sees what is pushed; suitability is decided in queueLogic.cloudSuitable.
// Off by default: with features.cloud false in queue.config.json the cloud commands answer "Cloud is off" (exit 0), except setup and on.
//   node scripts/orchestrator/queue.mjs cloud setup                      (what cloud tracks need, what is in place, the next step; changes nothing)
//   node scripts/orchestrator/queue.mjs cloud on|off                     (features.cloud in queue.config.json)
//   node scripts/orchestrator/cloud-start.mjs <id> [<id> ...] [--force] [--allow-upload]   (in a terminal: claude --cloud with the package)
//   ravenseat cloud settings | cloud set <setting> <value>   (all the cloud settings; cloud on|off hides or shows all of it;
//        cloud set collect auto weakens a guard and needs --i-understand --by owner, cli/settings.mjs guardWeakening)
//   ravenseat cloud collect [<id> ...] [--dry-run]   (finished sessions home: cloud done, worktree, prepare-track, receive; then merge)
//   node scripts/orchestrator/cloud-go.mjs [<sessions>] [--single] [--dry-run] [--force] [--allow-upload]   (several sessions in one go, by priority)
//   node scripts/orchestrator/queue.mjs cloud send <id> [<id> ...] [--force]   (without a terminal, only with cloud.start routine: fires the
//                                                                  scheduled task once, never retries; lib/cloudFire.js)
//   node scripts/orchestrator/queue.mjs cloud check [--json]             (one read of the remote: which cloud tasks have pushed, and the finish
//                                                                  marker on the branch; changes nothing in the queue. The pulse does the
//                                                                  same at most every 5 minutes)
//   node scripts/orchestrator/queue.mjs cloud                            (the cloud sessions running, and the pending ones that are suitable)
//   node scripts/orchestrator/queue.mjs cloud-package <id> [<id> ...] [--out <file>] [--force]   (self-contained message; stdout without
//                                                                  --out; refuses with the reasons when a task is not suitable.
//                                                                  More ids = a bundle in one cloud session: at most 4, total estimate
//                                                                  <= 120 min, own branch/commit/push/report line per id)
//   node scripts/orchestrator/queue.mjs cloud-bundles [--max 4] [--max-min 120]   (proposed: cloud-suitable ones grouped by
//                                                                  project/feature, by priority)
//   node scripts/orchestrator/queue.mjs cloud start <id> [<id> ...] [--run <session-id|url>] [--force]   (picked by "cloud";
//                                                                  at most cloud.maxSessions at once, a bundle counts as one; exit 12
//                                                                  during the usage limit pause; again with --run only sets the run)
//   node scripts/orchestrator/queue.mjs cloud done <id> [--branch <branch>] [--sha <sha>]   (git fetch of the branch (default
//                                                                  the queue branch), at least one commit above <remote>/<baseBranch>,
//                                                                  the local queue branch is set to it, then review; the orchestrator
//                                                                  runs receive and merge, so the gates and the evidence are local)
//   node scripts/orchestrator/queue.mjs cloud cancel <id>                (= release)
//   The time log gets cloud-start, cloud-done and cloud-aborted.
//
// Batch queue: small tasks that do not fit naturally into a track of the right size (K 90-120 min content, D about 40,
// U about 60), and that do not block anything, are added with "batched": true. They are shown, but never started or picked alone
// (not even with --force) and are counted separately in show/state. `add`/`edit` reject batched for D+, for tasks other
// open tasks depend on (depends_on), and for tasks with an open owner question; and a task depending on one in the batch queue.
// `edit <id> --json '{"batched":false}'` takes it out again. The logic: queueLogic.batch*.
// The small-task guard: `add` rejects a task with an explicit content_min below the class's lower target when it is not D+,
// does not block and is not waiting on the owner: <= 10 min must be fixed now or batched (owner option), over 10 min with
// value <= 7 must be batched, and without value the owner is asked. `"own_track": "<reason>"` overrides. The logic:
// queueLogic.smallTaskError.
//   node scripts/orchestrator/queue.mjs batch                          (the groups project -> class, the features in them and
//                                                                  shared files, sum of contentMinutes against the target; "READY
//                                                                  FOR PACKING" from the lower target: K 90, D 30, U 45)
//   node scripts/orchestrator/queue.mjs batch pack <id> <id> ... --id <new-id> [--title "..."] [--expect-changed <iso>]
//        (one new track: same class, never D+, same open owner question; content_min summed, value/migr_tens max,
//         depends_on union minus the parts, ownership/requires/labels union, project/feature shared or the first,
//         merged_from; mission file <dataFolder>/mission/<new-id>.md with the parts' missions in full; the parts
//         cancelled with the remark "merged into <new-id>"; depends_on in other tasks repointed. All or nothing.
//         The parts' bonus findings go along: in the mission under each part, their files owned, 5 min each, counted
//         in the default title, and the answer says "N bonuses taken along".)
//   node scripts/orchestrator/queue.mjs batch pack --auto [--execute]   (proposals for the ready groups, with id <prefix>S<n>;
//                                                                  --execute packs all of them in one write)
//   node scripts/orchestrator/queue.mjs batch pack --by-file [--execute]   (one track per hot file: small tasks and review rests that share an owned file; prints the gate cycles saved)
//   node scripts/orchestrator/queue.mjs fold --suggest [--json] [--no-pick]   (FOLD-1: per waiting task the best waiting host, its band and reason, and the count per band; changes nothing)
//
// Areas, focus period and parking (the logic is in lib/queueLogic.js). All fields are optional; without focus and without parked
// the queue is ranked by priority alone.
//   node scripts/orchestrator/queue.mjs area <oid> --title "..." [--description "..."] [--projects <pid> ...] [--remove <pid> ...]
//        [--expect-changed <iso>] [--json]
//        (creates/changes an area and sets the projects' `area`; a project belongs to one area. --delete refuses
//         when a project or the focus uses the area.) Also: queue.mjs project <pid> --area <oid|none>.
//   node scripts/orchestrator/queue.mjs areas                        (area -> projects, waiting, ready ones, min left, parked)
//   node scripts/orchestrator/queue.mjs focus                          (current focus, the stages, dragged along, Next up, notice)
//   node scripts/orchestrator/queue.mjs focus set <stage> [<stage> ...] [--rest wait|fill] [--to <date>] [--name "..."]
//        [--without-dependencies] [--continue-when-empty on|off] [--by "..."]
//        (stage = area:<oid>, project:<pid>, feature:<pid>/<name>, task:<id> (one task) or a bare area/project/task
//         name (written with its type when it names more than one). Everything in stage 1 before everything in stage 2,
//         regardless of score; within a stage, score applies. The most specific stage wins (task, feature, project, area).
//         --rest fill: tasks outside the focus fill slots the focus does not use; wait: they do not start. Left out = the
//         config focus.restDefault (fill by default, B22); an explicit --rest wins, and a stored focus keeps its rest.
//         Dependencies of focus tasks are dragged along (transitively) unless --without-dependencies. --to YYYY-MM-DD = up to
//         and including that day (UTC). Pause on a project takes precedence.
//         When the focus has ENDED (every stage done, or the period over), the setting continueWhenEmpty decides:
//         off (the default, config focus.continueWhenEmpty) = the queue is paused (fill starts nothing), focus.finished_at
//         is stamped and ONE owner question focus-done-<from> is registered (Waiting on you: "Set a new focus" or
//         "Continue the regular queue"; the second lifts the pause). on = the queue continues as without focus, with
//         one line. --continue-when-empty on|off overrides the config for this focus. No focus set = not affected.)
//   node scripts/orchestrator/queue.mjs focus add <step|id> [--at <n>] [--by "..."]
//   node scripts/orchestrator/queue.mjs focus remove <step|id> [--by "..."]
//        (change the list in place, the rest of the focus stays as it is. A bare task id = task:<id>. --at is the
//         1-based place (default: last). Adding a step already in the list changes nothing (exit 0, with a message).
//         Refused with exit 1 and nothing changed: no focus set (use focus set), an unknown step or task id, --at out
//         of range, a step not in the list, and the last step (use focus off). One changelog entry: queue.mjs undo.
//         focus add takes several steps too: they go in together at --at, in the given order, one changelog entry;
//         a step already in the list is skipped and named. --json answers with one JSON line and --expect-changed
//         <iso> refuses with exit 6 when the queue changed after that version: the board's card actions use both.)
//   node scripts/orchestrator/queue.mjs focus evaluate [--json] [--all]
//        (each stage with open, ready, minutes left, rests (batch queue, proposals, waiting only on owner questions,
//         QA with the owner) with a suggestion per rest, and status active | done-with-rests | done.)
//   node scripts/orchestrator/queue.mjs focus clean [--dry] [--by "..."]
//        (takes out the stages with status done; done-with-rests stays until the rests are settled. The removal is
//         recorded in focus.history and the changelog (queue.mjs undo). The last stage is never taken out by itself.
//         receive, set <id> done|cancelled and fill do the same automatically, with one line per stage in the output.)
//   node scripts/orchestrator/queue.mjs focus off
//   node scripts/orchestrator/queue.mjs focus save --file <plan.json> [--dry] [--expect-changed <iso>] [--json] [--by "..."]
//        (the plan view on the board: { order, now_count?, rest?, to?, name?, drag_with_dependencies?,
//         pause?: [pid], continue?: [pid] } in ONE change, all or nothing. Empty order = focus off. now_count =
//         how many stages the board shows in "Now".)
//   node scripts/orchestrator/queue.mjs park <id> ... [--reason "..."] [--to <date>] [--by "..."]   (put on hold: status stays
//                                                                  waiting; next, start and pickable skip it; pick
//                                                                  and start require --force. Only waiting and proposed.)
//   node scripts/orchestrator/queue.mjs continue <id> ...                (takes it off hold)
//   Warning when the focus has nothing ready or the period is over: in `next`, `show`, `focus` and `state` (the field focus).
//
// Bulk edit, undo, block moves and project proposals. Everything happens under the lock and is all or nothing.
//   edit-many: the fields `parked` (true | { reason?, to? } | null = take off hold; only waiting and proposed, like park) and
//        `batched` (true | false/null; same rules as add/edit), and the register fields area, fileRoot and features.
//        --dry: preview (what changed, warnings, the queue's version `changed`), writes nothing.
//        --expect-changed <iso>: refuses with exit 6 when the queue has changed after that time (the board previewed an
//        older queue). --json: the answer as JSON (for the board).
//   node scripts/orchestrator/queue.mjs rank <id> ... --top|--bottom|--over <id>|--under <id> [--dry] [--expect-changed <iso>]
//        [--json]   (moves tasks as a block within the focus stage and keeps their mutual order; new
//                    priority_bonus. --json: the answer as JSON for the board)
//   node scripts/orchestrator/queue.mjs undo [--show] [--nr <n>] [--expect-changed <iso>] [--json]
//        (rolls back the last changelog entry that is not undone; refuses when a field has changed since. --nr: only
//         when the last undoable entry is no. n, so the board's "Undo" never rolls back someone else's change.
//         The changelog (`changelog`, the last 50) is kept by edit, edit-many, rank, park, continue, project
//         and classify.)
//   node scripts/orchestrator/queue.mjs undo <id> [--dry] [--yes]
//        (takes a merged task back out of baseBranch: finds its merge commit (merge_commit, else the "Merge branch" subject
//         on baseBranch's first-parent line), shows the plan (the files, the later tasks that share a file or depend on
//         it, the hand commits that share one, the tasks that will wait for it again), asks y/N (--yes for scripts; no
//         terminal and no --yes: nothing done; --dry: only the plan), then `git revert -m 1` as ONE new local commit (never
//         force, reset or push), the task back to waiting with a note (merge_commit moves to `undone`), and the base gate
//         on the new tip as after a merge (red: exit 9 and a base fix task). Refused, nothing changed: in a track worktree,
//         the main checkout not on baseBranch, uncommitted tracked changes, the merge lock held, a git operation in
//         progress, a cut-off merge, not in baseBranch, not a merge commit, undone before. A conflicting revert is aborted
//         (git revert --abort) with the steps by hand. cli/undo.mjs, lib/undoMerge.js.)
//   node scripts/orchestrator/queue.mjs classify [--file <in.json>] [--without-project] [--disagree] [--execute] [--json]
//        (project proposals: longest prefix, the plan in source/mission, fileRoot (`project <pid> --file-root <path ...>`).
//         Without --file: tasks in the queue, "move" (confident proposals for tasks without a project; --execute sets them) and
//         "Sort" (uncertain ones, or disagreeing with the project they have; never changed automatically). --file: proposals for an add file.)
//   `add` warns when the project is missing (with the proposal and the signal) or conflicts with strong signals, and about a feature
//   that is not in the project's `features`. `project` warns about one-char prefixes and overlapping prefixes.
//
// The plan register (the logic is in lib/queuePlan.js; see docs/plan-register.md). The register is <dataFolder>/plans.json, its own file
// alongside queue.json (plan work never bumps the queue's version), with the same lock, atomic writes, --expect-changed (against
// plans.json), changelog and undo. The file is created by the first writing plan command. Module = area (`queue.mjs area`),
// project = `queue.mjs project`; a plan entry points to documents, it does not copy them.
//   node scripts/orchestrator/queue.mjs plan show [--module m] [--project p] [--priority now owner …] [--maturity …]
//        [--search "..."] [--all] [--json]          (dropped ones are hidden without --all or --priority drop)
//   node scripts/orchestrator/queue.mjs plan get <id|project|module> [--json]   (entries, sources, queue status, owner questions
//                                                                             and copy line)
//   node scripts/orchestrator/queue.mjs plan new --file <json> [--asked-in-chat] (one entry or a list; --asked-in-chat
//        records that the owner questions were asked in the chat, so a priority owner entry needs no linked question)
//   node scripts/orchestrator/queue.mjs plan edit <id> [--field name=val ...] [--set '{"field":...}']   (null or name=
//        removes the field)
//        --skip-decision "<reason>" records that a large plan skips its decision section (decision_skip, lib/planGate.js);
//        setting an L/XL or zone plan to ready without a complete section warns (plans.readyCheck advisory) or is
//        refused (block)
//   node scripts/orchestrator/queue.mjs plan shape --tasks <n> [--zones D-0001,...] [--plan <PL-id>] [--json]
//        (the shape-first question for a request that splits into more than shape.threshold tasks; read-only)
//   node scripts/orchestrator/queue.mjs plan checkpoint [--plan <PL-id>] [--smallest] [--stage <id,id>] [--success "..."]
//        [--json]   (PG-4, lib/checkpoint.js: stage a gated plan? With --stage, the CP-<plan> question for the add file:
//        the rest waits on it, and it stays hidden until the stage tasks are done; read-only)
//   node scripts/orchestrator/queue.mjs plan prioritize <id…> <now|owner|later|drop> [--category security for-prod important]
//        [--reason "Rule 3: ..."]   (all or nothing; drop requires --reason)
//   node scripts/orchestrator/queue.mjs plan prioritize-many --file <json>   ([{ id, priority, category?, reason? }], all
//        the moves in one write: one lock and one changelog entry, all or nothing)
//   node scripts/orchestrator/queue.mjs plan combine <to-id> <from-id...>     (the others are moved to the archive)
//   node scripts/orchestrator/queue.mjs plan verify <id> --findings "..." [--commit <sha>]
//   node scripts/orchestrator/queue.mjs plan undo [--show] [--nr <n>]
//   node scripts/orchestrator/queue.mjs plan capture "<title>" [--text "..."] [--file <json>]   (quick capture: a plan in the
//        Inbox with only a title; project general, later by the owner, idea, the inbox marker until it is sorted.
//        lib/planInbox.js)
//   node scripts/orchestrator/queue.mjs plan inbox [--json]                     (the captured plans not sorted yet)
//   node scripts/orchestrator/queue.mjs plan propose <id> --file <json>         (Claude's proposal for an Inbox item:
//        project, priority, maturity, size, summary, sources, merge, outline; applies nothing. lib/planProposal.js)
//   node scripts/orchestrator/queue.mjs plan accept <id> [--file <edits json>] --set-by owner   (the owner's Accept)
//   node scripts/orchestrator/queue.mjs plan decline <id> [--reason "..."] --set-by owner       (drop from the Inbox)
//   node scripts/orchestrator/queue.mjs plan merge <id> --into <to-id> --set-by owner           (merge into a plan)
//   node scripts/orchestrator/queue.mjs plan rules [--json]                     (the priority rules)
//   node scripts/orchestrator/queue.mjs plan active [<id> [--end]] [--by "..."] [--json]   ("Working now" cursor
//        active_session { entry, at, by } in plans.json; without an id the active ones are listed. No changelog, changed is not bumped,
//        and the cursor dies after 2 hours without a new pulse)
//   Writing plan commands take --dry (preview), --expect-changed <iso>, --json (answer as JSON), --by "..." and
//   --set-by agent|owner (default agent). An agent never changes a priority the owner has set, except rule 1
//   (security lifts to now; the field agent_boost shows it), and must always give priority_reason.
//   node scripts/orchestrator/queue.mjs finding "<title>" [--detail "..."] [--task <id>] [--files a,b] [--project <pid>] [--dry] [--json]
//   node scripts/orchestrator/queue.mjs draft-result [<id>] [--scratchpad <root>] [--out <file>] [--log <file>]... [--force] [--print]   (a track's track-result.md skeleton from git and its gate runs; status stays TODO. cli/draftResult.mjs)
//        (a track reports something it noticed outside its scope instead of fixing it: an idea in the plan register,
//         PL-FINDING-<n>, priority later, linked to the task (default: the task of the worktree's queue branch) and
//         deduplicated on the normalized title (the same title again adds the task and files and counts it). New until
//         triaged; `orchestrator pulse`, `show` and `state` (the field findings) show how many. lib/queueFindings.js)
//   node scripts/orchestrator/queue.mjs finding list [--all] [--json]   (the findings nobody has triaged yet; --all: every one)
//   node scripts/orchestrator/queue.mjs finding stages [--apply] [--json]   (the one-time stage import of old finding log
//        rows, GF-1: a dry run by default, --apply writes follow-up rows; idempotent)
//   node scripts/orchestrator/queue.mjs finding stats [--days N] [--json]   (the catch report, GF-2: per stage and source,
//        what only review caught, what slipped past green track gates, silent gate commands; read only)
//   node scripts/orchestrator/queue.mjs finding log --source external:<name> --stage <s> --severity H|M|L --class <c>
//        [--file <f>] [--line <n>] [--commit <sha>] [--task <id>] "<summary>"  |  finding log --from <file.jsonl>
//        (findings from a review run outside Ravenseat, XR-2; a half row refuses the call, nothing written)
//   node scripts/orchestrator/queue.mjs audit <init|next|record|resume|diff|report|sarif> ...   (the periodic,
//        reproducible audit, AU-2: a unit map of parts x checklist sections, units handed out within a cap and a token
//        budget, whole answers only, shallow answers never covered, confirmed findings also in the finding log with
//        stage audit, diff by fingerprint, report.md and SARIF; cli/audit.mjs, lib/auditLedger.js)
//   node scripts/orchestrator/queue.mjs xreview pack <id> [--out <dir>] [--max-bytes <n>]   (a neutral change package
//        bound to the branch tip for a review run by hand: diff without privatePaths, masked and capped, the locked
//        criteria, a report excerpt and the fixed answer format; XR-1, cli/xreview.mjs)
//   node scripts/orchestrator/queue.mjs xreview import <id> --source <name> <file>   (the answer as finding log rows,
//        review:external:<name>, stage review, the package's sha; a half row refuses the call, nothing written)
//   node scripts/orchestrator/queue.mjs xreview list [<id>] [--json] [--fix-file <file>]   (packages, imports and
//        verdicts per task; --fix-file writes plain file:line findings for resume --findings-file)
//   node scripts/orchestrator/queue.mjs xreview judge <F-id> accepted|false-positive|duplicate   (the owner's verdict)
//   node scripts/orchestrator/queue.mjs xreview list --sources [--json]   (per review source: H/M, unique, overlap,
//        false positives and duplicates, with the time and cost entered by hand; owner only)
//   node scripts/orchestrator/queue.mjs xreview cost <source> --minutes N [--usd X]   (the owner's time for a run, in the data folder)
//   node scripts/orchestrator/queue.mjs add --file <task.json> --plan <PL-id>   (links tasks without their own `plan` to
//        the plan entry; an unknown or merged entry is refused, the project is taken from the entry when missing, and the entry
//        becomes in-queue automatically. The field `plan` can also be in the file, and is set on existing tasks with edit-many.)
//   node scripts/orchestrator/queue.mjs plan check [--json] [--max N]   (unregistered documents, dead paths, stale,
//        statusDeviation, ruleDeviation, gaps, possible duplicates and capacity, and INDEX drift against the register
//        (make-index.mjs --check, the field `index` in --json); read-only)
//   node scripts/orchestrator/queue.mjs plan areas [--link] [--prune] [--dry] [--json]   (old name: plan modules; creates
//        the areas in config().areas (old name modules) that are missing in the queue; --link gives projects without an
//        area the proposal in config().projectAreaSuggestion (old name projectModuleSuggestion); it lists the areas the
//        config no longer has, and --prune deletes those no project points at and no focus step names)
//   node scripts/orchestrator/queue.mjs plan backup [--push] [--dry]   (runs the script in config().planBackup, with
//        QUEUE_ROOT = the project root; QUEUE_PLAN_BACKUP overrides the path. Not set up = explanation and exit 1)
// Documents and agreements: the register `documents` in plans.json (metadata only; the text stays where it is), with
// the same lock, --expect-changed, changelog and `plan undo` as the plan entries.
//   node scripts/orchestrator/queue.mjs plan doc show [--group g ...] [--status s ...] [--audience m ...] [--priority p ...]
//        [--problems] [--search "..."] [--all] [--json]   ("What must be done" at the top, then a table per group)
//   node scripts/orchestrator/queue.mjs plan doc get <DOC-id> [--json]   (versionSkew, next revision, links,
//        copy line)
//   node scripts/orchestrator/queue.mjs plan doc new --file <json>            (one document or a list)
//   node scripts/orchestrator/queue.mjs plan doc edit <DOC-id> [--field name=val ...] [--set '{...}']
//   node scripts/orchestrator/queue.mjs plan doc revise <DOC-id> [--version v] [--date YYYY-MM-DD] [--remark "..."]
//        (last_revised, new version and a line in revisions; gives a new next revision)
//   node scripts/orchestrator/queue.mjs plan doc check [--write] [--dry] [--json]   (the consistency checks in queuePlan.js, e.g.
//        the vendor list against config().documents and overdue revisions; --write enters the findings as problems with
//        source check:<type>; also shown in `plan check`)
//   node scripts/orchestrator/queue.mjs plan doc web [--write] [--dry] [--json]    (manual only: GET on the published
//        web addresses, whether they answer and the version stated there)
//
// Budget guard: with limits.dailyBudget set (USD API equivalent per local day, the owner sets the number) `next`
// proposes nothing and `start` refuses when today's usage has reached the limit. The usage is read from the time log
// (config().timeLog), deduplicated per agent (lib/timeCost.js, the same numbers as `log-time.mjs --cost`). Default: off.
// With a budget, `next`, `show` and `state` (costEstimate.budget) add a budget outlook: the calibrated estimate of what can
// start now (lib/costEstimate.js) against what is left today. Information only; the guard stops on measured usage.
//
// Night pause: with limits.nightRun = false (`queue.mjs limit nightRun off`) `next` proposes nothing (exit 5,
// "Night pause until 06:00 ...") and `start` refuses (exit 5) within the night window (limits.nightWindow, default 23-06, Norwegian
// time). Running tasks finish, and `set`/`deliver`/merge continue; only new starts stop. As with
// the budget guard (exit 4) this is not an empty queue. `start --force` overrides. Default: on (no night pause).
//
// Wind-down guard: when the active orchestrator session passes about 350k context, hook-context.mjs sets `windDown` in
// the orchestrator cursor. Then `next`, `start` and `fill` refuse (exit 6): the session finishes receiving, review, fix rounds and
// merges (`set`, `resolve`, `receive` work as before), updates the running handoverNote and is compacted.
// hook-after-compact.mjs lifts the wind-down after the compaction. Emergency rotation (the session has hung):
// `orchestrator pulse --session "<new name>"` (the new session takes the cursor) or `orchestrator stop` also resets.
// `start --force` (the owner's word) overrides.
//
// Load guard: with a free memory limit set (`queue.mjs limit minFreeMemoryPct 15`, or loadGuard.minFreeMemoryPct in
// queue.config.json; the queue's value wins), `next`, `start` and `fill` refuse new starts (exit 7, "THE MACHINE IS
// FULL: ...") while free memory (os.freemem / os.totalmem) is below the limit. `show` and `state` show the reason.
// Running tracks finish. `start --force` and `fill --over-load` override. Default: 10 (off on macOS).
// Above that hard stop, the slots are load-aware (lib/loadSlots.js): `next`, `start`, `fill`, `show` and `state` open
// fewer than maxConcurrent slots while free memory is below loadGuard.allSlotsFreeMemoryPct (default 15), at least
// loadGuard.minSlots (1), and print why ("LOAD: 2 of 5 slots: free memory 18 % ..."). loadGuard.adaptive false or
// QUEUE_LOAD_ADAPTIVE=off turns it off; `fill --over-load` and `start --force` skip it.
// QUEUE_LOAD="free=<pct>,cpu=<pct>" replaces the measurement (tests).
//
//   node scripts/orchestrator/queue.mjs handover archive [--dry]   (moves dated log entries older than 24 h from
//                                                                  <dataFolder>/handover-ongoing.md to
//                                                                  handover-archive/<year-month>.md and warns when "Now"
//                                                                  has over 40 lines; --dry writes nothing. Run at every
//                                                                  compaction and at takeover; lib/queueHandover.js)
//   node scripts/orchestrator/queue.mjs handover now               (prints only the "Now" part of the note; the archive is
//                                                                  read with grep when needed)
//   node scripts/orchestrator/queue.mjs handover write --from <file> [--append]
//                                                                  (writes the note, or adds the file to its end, in a store
//                                                                  transaction; an empty file without --append is refused)
//
// "Follow up" entries (observations with a start, an end, goals, a log and a fixed report template; <dataFolder>/follow.json,
// the same lock as the queue; the rules in lib/queueFollow.js). `show` and `orchestrator pulse` show the active ones and
// TO REPORT (the day is the local calendar day). Off by default: with features.follow false in queue.config.json the
// follow commands answer "Follow is off" (exit 0) and show and pulse print no follow-up lines:
//   node scripts/orchestrator/queue.mjs follow                          (the list: status, period, number of log entries)
//   node scripts/orchestrator/queue.mjs follow add --file <json>        ({ id: "F-...", title, why, start, end, owner,
//                                                                  goals: [{ name, how, expected }], related?,
//                                                                  close_action? }; end after start, unique id)
//   node scripts/orchestrator/queue.mjs follow log <id> [--text "..."] [--value name=x ...] [--source "..."]
//   node scripts/orchestrator/queue.mjs follow show <id>
//   node scripts/orchestrator/queue.mjs follow report <id>              (writes <dataFolder>/follow/<id>-report.md from the
//                                                                  template, status reported; the assessment is the
//                                                                  orchestrator's)
//   node scripts/orchestrator/queue.mjs follow close <id> --decision "..." [--cancelled]   (the owner decision; writes the
//                                                                  report again with the decision and shows the close action)
//   node scripts/orchestrator/queue.mjs follow extend <id> --to <YYYY-MM-DD>
//
// Exit codes: 0 ok, 1 error, 3 empty queue (state), 4 the daily budget is used up (next, start), 5 night pause (next,
// start), 6 the orchestrator is in windDown (next, start, fill) or the queue has changed since the preview
// (--expect-changed), 7 the machine is full (the load guard; next, start, fill), 13 ACTION
// (pulse-check; 2 is its usage error), 15 the queue is drained (pause --drain; next, start, fill; resume lifts it).
//
// Task fields (see queueLogic.validate): id, title, domain, class (K|D|D+|U), mission (path to a track description
// or the text itself), value (1-10, default 5), content_min (min for a K track, default 30), migr_tens (number of
// blocks of migration numbers, 0 for client/investigation; only used with the migration flow), depends_on [id], waiting_on
// [owner question id], owned_files [path or folder/], owner_db [feature], shared_patch [shared feature], source (origin,
// free text, read by nobody), sources ([{ path, anchor?, role? }], the task's own reading material, narrowing its plan
// entry; shape checked by queuePlan.sourceListErrors), added_by, project (pid), plan (plan entry id in plans.json),
// feature (short name), labels (e.g.
// ["visual"]), requires (resources, see queueLogic.REQUIRES), batched (true = batch queue), fixes (id or [id]: the
// task(s) this fix task fixes; the ids must exist, stored as a list, lib/fixLinks.js). Set by the tool: picked_by,
// picked_at, qa_status (waiting|ok|deviation), qa_note, qa_original (on a fix task), evidence ({ type, ref }, from the
// EVIDENCE line or qa evidence; see config().qa), qa_ok_by ("auto" when qa auto --run closed it).
// =============================================================

// The layout: this file is the usage above and the dispatch on the command word below. The code of the commands is in
// cli/, one module per area (tasks, taskEdit, view, owner, decide, run, merge, cost, doctor, finding, helpers, orchestrator, projects, batch,
// cloud, wait, plans with planShared, planCheck and planDoc), with the shared state in cli/context.mjs and the shared track
// helpers in cli/tracks.mjs. The usage comment stays here: lib/cliHelp.js reads it for `ravenseat help`.
// Each branch loads its own module with import() (review 2026-11-11, E2): a command loads context.mjs and the one module
// it runs (and what that module imports), not all of them. __tests__/queueDispatch.test.ts reads the branches and loads
// each module on its own, so a module that only worked after the others had loaded is caught there.
import fs from 'node:fs';
import { a, command, CONFIG, CLI, die, HERE, KK, require } from './cli/context.mjs';

// ---- Switched-off modules (features in queue.config.json, lib/queueConfig.js) ------------------------------------
// The commands of a module that is off answer that with exit 0 (not an error: the project chose it). The plan register
// is never switched off here: skills use it, only the board hides Plans.
const MODULE_COMMANDS = { cloud: 'cloud', 'cloud-package': 'cloud', 'cloud-bundles': 'cloud', follow: 'follow' };
// `cloud setup` and `cloud on` are how a project that has it off finds out what it needs and turns it on.
// Work that is still out there can be brought home with it off too (cloud.mjs says so at cloud off and in the pulse).
const CLOUD_WHILE_OFF = command === 'cloud' && ['setup', 'settings', 'set', 'on', 'off', 'check', 'collect', 'done', 'cancel'].includes(process.argv[3]);
if (MODULE_COMMANDS[command] && !CLOUD_WHILE_OFF && !KK.featureOn(MODULE_COMMANDS[command], CONFIG)) {
  console.log(KK.featureOffText(MODULE_COMMANDS[command]));
  process.exit(0);
}

// The stuck sweep's throttled run (JAM-9, lib/stuckPiggyback.js) rides on the commands that touch the queue.
if (['show', 'fill', 'receive', 'merge', 'add', 'edit', 'wait'].includes(command)) {
  (await import('./cli/pulseCheck.mjs')).stuckPiggyback();
}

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
  !['--full', '--all', '--grouped', '--project'].some((f) => a.includes(f))
) {
  (await import('./cli/view.mjs')).cmdShowSummary();
} else if (command === 'show') {
  (await import('./cli/view.mjs')).cmdShow();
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
  (await import('./cli/wait.mjs')).cmdWait();
} else if (command === 'decide') {
  (await import('./cli/decide.mjs')).cmdDecide();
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
} else if (command === 'board-setting') {
  (await import('./cli/board.mjs')).cmdBoard();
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
  (await import('./cli/xreview.mjs')).cmdXreview();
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
} else if (command === 'store') {
  (await import('./cli/store.mjs')).cmdStore();
} else if (command === 'surface') {
  (await import('./cli/surface.mjs')).cmdSurface();
} else if (command === 'catalog') {
  await (await import('./cli/catalog.mjs')).cmdCatalog();
} else if (command === 'owner-log') {
  (await import('./cli/ownerLog.mjs')).cmdOwnerLog();
} else if (command === 'settings') {
  (await import('./cli/settings.mjs')).cmdSettings();
} else if (command === 'share') {
  await (await import('./cli/share.mjs')).cmdShare();
} else if (command === 'private') {
  (await import('./cli/private.mjs')).cmdPrivate();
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
  (await import('./cli/cloud.mjs')).cmdExternal();
} else if (command === 'rescue') {
  (await import('./cli/rescuePulse.mjs')).cmdRescue();
} else if (command === 'pulse-check') {
  (await import('./cli/pulseCheck.mjs')).cmdPulseCheck();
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
} else if (command === 'handover') {
  // ---- The ongoing handover note in two parts (rules: lib/queueHandover.js) ----
  (await import('./cli/orchestrator.mjs')).handoverCommand();
} else if (command === 'follow') {
  // ---- The "Follow up" entries (see the top of the file and lib/queueFollow.js) ----
  (await import('./cli/orchestrator.mjs')).followCommand();
} else if (command === 'wiring') {
  // ---- The wiring spec's open items (lib/wiringItems.js) ----
  (await import('./cli/wiring.mjs')).cmdWiring();
} else if (command === 'review-item') {
  // ---- The reviewers' findings as items on the task (lib/reviewItems.js) ----
  (await import('./cli/reviewItem.mjs')).cmdReviewItem();
} else if (command === 'issues') {
  // ---- GitHub issues, read only and on command (lib/githubIssues.js); `issues report` writes (cli/ghWrite.mjs) ----
  await (await import('./cli/issues.mjs')).cmdIssues();
} else if (command === 'pr') {
  // ---- GH-4: one draft pull request per batch, opt-in and asked (lib/ghOutbound.js) ----
  await (await import('./cli/ghWrite.mjs')).cmdPr();
} else if (command === 'release-notes') {
  // ---- GH-5: a release notes draft from the merged tasks; --github --post makes a draft release (lib/releaseNotes.js) ----
  await (await import('./cli/ghWrite.mjs')).cmdReleaseNotes();
} else if (command === 'audit') {
  // ---- AU-2: the periodic audit (cli/audit.mjs; the format rules in lib/auditLedger.js) ----
  await (await import('./cli/audit.mjs')).cmdAudit();
} else if (command === 'run') {
  // ---- SEAM-5: stateless headless tick (ravenseat run --once [--auto-merge] [--json]) ----
  (await import('./cli/runOnce.mjs')).cmdRunOnce();
} else if (command && command !== 'help') {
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
  die(
    'Use: ravenseat <init|add|approve|ask|show|next|start|set|edit|resolve|resolutions|question|limit|state|trackFile|' +
      'projects|project|edit-many|pickable|pick|deliver|release|qa|external|orchestrator|cloud|cloud-package|batch|' +
      'area|areas|focus|park|continue|pause|rank|undo|base|classify|plan|fill|receive|merge|info|explain|activeOnes|next-migr|migr|' +
      'capacity|stats|schedule|compact|diagnose|doctor|instructions|machine|heavy|test|finding|cost|handover|deliveries|resume|attempt|follow|triage|wait|decide|unlock|surface|catalog|owner-log|settings|wiring|review-item|issues|pr|release-notes|pulse-check|since|run|audit> ...  (see the top of the file)',
    command ? 1 : 0,
  );
}
