# Work queue reference: everyday commands

Part of the [work queue reference](../queue.md). The command table, forecast, schedule, cost estimates, auto-accept and follow-up entries.

## Everyday commands

| Command | What it does |
|---|---|
| `init` | Creates an empty queue (run once per project) |
| `add --file task.json` / `add --json '{…}'` [`--description "…"`] [`--answer-json`] | Adds one task or a list. One `WARNING: task links` line names a dead link, an anchor without a heading or a gitignored source (the task is added anyway; see [Task links](tasks.md#task-links)). `--description` sets the [description](tasks.md#the-description) of the one task added, `--risk-first "…"` its [riskiest assumption](plan-quality.md#riskiest-assumption-first). `--answer-json`: one JSON line instead of the text, with `linkProblems` (and `descriptionWarning` when a description is over the soft limit) |
| `decide [--json] [--max N]` / `decide --today` | Everything waiting on the owner (questions, QA, proposals, stuck work) as one list, most impact first, each answer with its exact `ravenseat` command; read only (it remembers which id each number is). `/ravenseat:decide` walks it one decision at a time / what was decided today, and [Decided for you](plan-quality.md#decided-for-you) |
| `decide --apply-recommended --ids <ids\|words> [--except <ids>] [--partial]` | The owner's bulk answer: the recommended answer of each item, through the same commands `decide` prints (`--by owner`). `--ids` takes ids, or the owner's words on the list `decide` printed last: `1-5,7`, `all`, `all except 4`; `explain 2` prints item 2 in full and applies nothing. Numbers are refused, naming the ids, when the list changed since it was printed. A "Seen" card is marked Seen, not refused |
| `decide --seen <ids> --by owner` | Records "Seen" on stuck cards whose recommendation writes nothing (`<dataFolder>/decide-seen.json`): they stay out of `decide` and the board until their facts change (another stop, a new run) |
| `resolve`, `decide --seen`, `plan` or `catalog` owner call with `--owner-said "<your latest chat message, word for word>"` | Keeps your chat line with the owner answer (owner_said in the change log). With `approvals.ask` off and a Permission prompts group in force that covers the command, the call passes without the guard's question only when the line is your latest message in the session word for word (spaces folded), and only once per message; a paraphrase, a part of it, a second call quoting the same message, `decide --apply` or `--apply-recommended`, an `ask-<n>` line or `--by theBoard` keeps the question |
| `approve <id> [--by owner]` | Approves a proposal (`--by` records who) |
| `proposals [auto [on\|off] …]` / `proposals log` / `proposals undo <id>` | Lists the proposals waiting, and auto-accept of proposals by the owner's rules (default off) / what was auto-accepted / back to proposed (see below) |
| `forecast [--project <pid>] [--days 28] [--json]` | When the remaining tasks are done at 50, 85 and 95 % (Monte Carlo, see below) |
| `schedule [--json] [--next <n>]` | The queue played forward: per focus step the expected end and the task count, the next tasks with a rough start and length; read only (see [Schedule](#schedule)) |
| `show` / `show --full` | Short view (under about 3,000 characters; names up to 5 proposals with the track they came from) / full table |
| `next` | What can start now, without changing anything |
| `triage` / `triage <id> --verdict ready\|done\|stale\|adjust [--note "…"] [--plan ok\|notes\|ask --plan-note "…" [--plan-files "a.ts:12, b.md"]]` / `triage <id> --prompt --scratchpad <dir>` | The tasks that need an intake verdict or a plan review before they start / record the triage helper's verdict (done and stale become an owner question, adjust adds the note to the mission) and its PLANREVIEW line (`--plan` alone works too; see [plan review](plan-quality.md#plan-review-before-a-risky-task)) / write the triage prompt again (see orchestration.md, Intake triage) |
| `fill --scratchpad <dir>` | Starts as many tasks as the limits allow and writes the mission prompts |
| `receive <id> [--full-review] [--all]` | Receives a finished track: reads the RESULT line, builds the review package. After a fix round the package holds only the commits since the last review, with the previous findings; the same reviewers. `--full-review` gives the whole package. The scope facts and the proposed catalog choices are one summary line each, with the details in `00-package.md`; `--all` prints a line per fact. Commits without `track-result.md` give a `REPORT MISSING` line: only the report is missing, so ask the agent for it or write it from the commits (`git log <base>..<branch>`), then receive again, not `resume --reason context`; a PARTIAL given without the report on a branch with commits gets the same advice, and `resume --reason context` stays for a PARTIAL whose report says what is left. Uncommitted files in the track's worktree are named (`UNCOMMITTED in <worktree>`). When no worktree has the branch checked out, `receive` and `merge` use a worktree whose HEAD is detached at exactly the branch tip and say so in one line; detached at any other commit is still refused. A red quick gate run of ravenseat's own on the unchanged tip is reused, not run again; `--rerun-gates` runs it anew. A second receive of the same id while one is live stops with ALREADY RECEIVING and the live run's `--wait` line. |
| `deliveries` | Tracks with a `track-result.md` (RESULT line on top) that is not received yet; the pulse prints new ones as `NEW DELIVERY` |
| `resume <id> --reason fix\|context [--new-agent]` | Writes `prompt-<id>-r<N>.md` for a new agent on the same branch (fix round or continuation of an adopted track). A running attempt is refused, unless the queue shows its agent is gone (the `GONE` line): then resume ends it and saves its uncommitted work first (`resume.saveUncommitted`). A fix round first tries to continue the agent that delivered: `CONTINUE`, the brief `fix-<id>-r<N>.md` and a SendMessage line, when it was active within `fixRound.continueWithinMin`. `--new-agent` skips that. A new fix agent gets a short mission with a pointer to `mission-<id>.md` |
| `merge <id>` | Merges the track branch into the base branch (after review). A migration file from a task without a migration block stops at the merge guard (exit 4), also with no migration flow configured, and is never pushed by itself. Exit 9: the base branch is red (the base gate, see orchestration.md; only its fix task merges, `--force-red-base` overrides and is logged). Exit 4: the merge guard stopped it (protected paths the task does not own); `--allow-guard` overrides. Exit 1: the quick gates were red at the last receive (`gate_check`): a fix round, or `ravenseat receive` again when commits came after it; `--force-red-gate` overrides and is logged. A PARTIAL delivery stops the merge unless you pass `--allow-partial` (on the owner's word, logged); a later round that delivers DONE clears the stop. With `--allow-partial` the merge, the migration push, the gates and fill run as usual, but there is no done step: the task stays in review with a remark that the rest remains, `delivered_partial` stays set, the track branch and worktree are kept, and tasks that depend on it stay waiting (no cost measurement, no focus cleanup either). Continue the rest with `ravenseat resume <id> --reason context`, then `receive` and `merge` again; a second `merge` or `merge --resume` before that says so and changes nothing |
| `undo <id> [--dry] [--yes]` | Takes a merged task back out of the base branch. Finds its merge commit (`merge_commit`, else the merge log), shows the files and the later tasks or commits that share a file or depend on it, asks y/N (`--yes` for scripts, `--dry` only shows the plan), then `git revert -m 1` as one new local commit: never force, never a rewrite, never a push. The task goes back to `waiting` with a note, and the base gate runs on the new tip as after a merge (red: exit 9 and a fix task). Refused with nothing changed in a track worktree, on another branch, with uncommitted changes, while a merge runs or git has an operation in progress; a revert that conflicts is aborted with the steps by hand. Bare `undo` is still the changelog undo, and its text form starts with one line saying so and pointing here. It is in the lite help too |
| `wiring <id>` / `wiring <id> <item> --commit <sha>` / `wiring <id> <item> --reject "<reason>"` | The task's wiring items from the track's `WIRE` lines, and closing one: done in a commit that is in the base branch and changes the item's file, or rejected with a reason (required). `done` waits until none is open (`wiring.stop`); logged, so `undo` takes it back |
| `review-item <id>` / `review-item <id> <item> --commit <sha> \| --done "<what>" \| --task <id> \| --batch \| --reject <code> --note "<sentence>"` / `review-item <id> --defer-all-L` | The task's review items from the reviewers' `FINDING` lines (`<reviewer>#<round>:<code>`), read in on every call, so before merge too, and closing one: fixed in a commit in the base branch or on the task's own branch that changes the item's file, placed in an unfinished task or the `review-rest` batch task (a LOW marked before-merge only with `--task <id> --note "<why>"`), or rejected with a code and one sentence. `--defer-all-L` moves every open LOW that may wait into one batch task. A commit that changes another file closes an item with evidence: a docs change (README, `docs/`) for a finding that asks for docs, a file the finding text names, or the key in the commit message; otherwise `--fixed-elsewhere "<one line why>"`, kept in the finding log; it counts as fixed, never rejected. A fix outside git (a dashboard, a hosted setting) closes with `review-item <id> <item> --done "<what fixed it>"`: fixed, ref `outside-git`, the text as the note, with `--by` on the item and in the finding log. `review-item <id> --round <n> --commit <sha>` closes every open item of that round the commit fixed, one line each, and names the rest. `review-item <id> --map "<item>=<task>\|batch\|fixed:<sha>,..."` places many in one call, all or nothing. Findings sent to an existing review-rest task go into its mission, and its title counts them ("N deferred finding(s)"). Each close writes a finding log row. `done` waits until none is open (`reviewItems.stop`); logged, so `undo` takes it back |
| `set <id> <status>` | Sets status by hand. `done` warns (never stops) when the task never started or its branch has commits that are not in the base, names the tasks it frees and gives the way back (`set <id> review`, then `merge <id>`) |
| `cancel <id> [--remark "…"]` | Cancels a waiting or proposed task (decline a proposal with `--remark "declined: …"`); logged, so `undo` puts it back. Running and review tasks: `set <id> cancelled` |
| `edit <id> --json '{…}'` [`--answer-json`] | Changes fields (logged; `undo` rolls it back). An edit that writes `plan`, `sources` or `source` gets the same task links line as `add`; `--answer-json` carries it as `linkProblems` |
| `edit <id> --description "…"` | Sets or replaces the [description](tasks.md#the-description); `--description ""` removes it. Logged like any edit |
| `edit <id> --risk-first "…"` | Sets or replaces the [riskiest assumption](plan-quality.md#riskiest-assumption-first); `--risk-first ""` removes it. Locked after the start (`--by owner` on the owner's word) |
| `info <id> [--history]` | Short view of one task: the description under the title, `fixes` and `fixed by` when it has fix links, and its links (`plan`, `sources` with anchors and roles, and the origin `source`). `--history` (`--json` for data) lists what happened with it, oldest first, the same list as the board panel's History |
| `explain <id> [--json]` | Why one task stands where it stands, from the rules the queue starts by: what blocks a waiting task (dependency, owner question, file or DB conflict, parking, focus, an uncommitted file), a stop on the whole queue, the full limits and its place among the startable ones; for a running task when it started, the round, an open block and the last sign of life with its source, SILENT over `silentMin`. Read-only |
| `question` / `resolve <q> --answer "…" [--early]` | Owner questions / answer one (waiting tasks get the answer in their mission). A question with `after` (a [checkpoint](../plan-register.md#staged-queueing)) stays hidden until those tasks are done; `--early` answers it before that |
| `question <q> --text "…" --choice "…" --choice "…"` / `resolve <q> --choice <n\|text> [--answer "note"]` | Answer options on a question: 2-4 choices, each at most 60 characters, no duplicates (`--no-choices` removes them; in an add file: `"choices": [...]` under `question`). The order is kept as written everywhere, so the number is the `--choice` number; give `--recommendation` the exact text of one choice to mark it. The stored answer is the choice's text, plus ` (note: …)` with `--answer`. `ravenseat question` and the after-compact summary list the choices numbered, and the board shows them as buttons (the recommended one as "As recommended: <choice>"). `--context "…"` (optional, `"context"` in an add file) is the background, why it is asked, kept apart from the question text; the board shows it under the recommendation; an update can replace it with a new text, never clear it |
| `question <q> --text "…" --category <key> --context "…" --if-yes "…" --if-no "…" --recommendation "…"` | The card fields. A NEW plain question (type `question`) from `ravenseat question` or `add` needs all of them, in lite mode as in full: the category (one of the keys in `ask-catalog/categories.json`: legal, security, architecture, database, dependency, delete, product, followups, ui, technical), the context (at most 600 characters), the recommendation (one of the choices when there are choices), and what follows if the owner takes the recommendation (`--if-yes`) or not (`--if-no`), each at most 300 characters and not the same. A missing field is refused with the list of what is missing. When there truly is no recommendation (only the owner can judge it), give `no_recommendation_reason` (in a JSON file, at most 300 characters) instead: then `--if-yes` and `--if-no` may be left out, and the board and `decide` show "No recommendation: <reason>" (an old post without one: "none was given, so this needs your call"); a recommendation set later drops the reason. The questions the queue builds itself (triage, plan review, CI infra, gate cannot run, fix-round cap, fix plateau, focus end, plan post-check) fill the card too; a test runs each through this check. A new condition, lawyer question or owner task needs `--context` only (why, and what waits on it). An update can replace the recommendation, context, if_yes or if_no but never clear them (`null` or an empty text is refused). Old posts are exempt and show as uncategorized. The question records the track that registered it; receive compares that with `ownerQuestions=<n>`: when fewer are registered, receive stops before review with one STOP line (the track, how many are missing, the exact `ravenseat question` command with every card field) and sends the delivery back as a fix round, the way a red done command does (`receiveChecks.unregisteredQuestions`; off, or a PARTIAL delivery: one NOTE and a card marked "Not filled in by the agent" that says "No recommendation: the track did not register this question"). Each answer (resolve, approve, decline, qa) writes an `event: "decision"` row to the time log (category, recommended, chosen, followed, by, surface, bulk; free text is never stored), and `resolutions[<q>]` gets `category` and `followed` |
| `wait [--debounce <s>] [--timeout <h>] [--since <log-nr>] [--check-min <n>]` | Every `--check-min` minutes (5, 0 = off) it also checks the tracks: a track no agent took or a silent one gives `TRACKS NEED A LOOK: ...` and exit 11, once per finding. Blocks until the owner acts (resolve, approve, `qa ok`/deviation, add, an answer through `resume --by owner`, or a logged edit by `owner`/`theBoard`) after the end of the changelog when it started, waits `--debounce` (30 s) for more, prints `OWNER ACTED: resolve Q12, Q14; approve T-40` (ids only) and `run: ravenseat resolutions --unlogged`, exit 0. `TIMEOUT, nothing changed` after `--timeout` (8 h), exit 0 (a normal end, not a failure). A chat answer in the session does not wake it; only a logged owner action does. One at a time: a second one prints `ALREADY WAITING (pid n)`, exit 0. The orchestrator starts it with `run_in_background` when only owner items are left (see orchestration.md, The loop). `ravenseat set` and a `resolve` without `--by owner` are not detected |
| `wait --pulse [--check-min <n>] [--scratchpad <dir>]` | The event pulse (WAIT-PULSE): instead of the track check, every `--check-min` minutes (5) a read-only pulse; it exits only on an item the orchestrator must handle: `PULSE ACTION: <n>`, one line each with its next command (`RECEIVE`, `RUN` for a finished receive, gate or merge run, `REVIEWERS` for a review package 10 min old with no reviewer started, `QUESTION` for one opened after the start, `STUCK` for a run with no output for `stuck.runQuietMin` while `stuck.stuckRun` is on, `NO AGENT`, `SILENT`), then `run: ravenseat pulse-check`, exit 0. A gate run still going, a receive waiting on the lock, a track waiting in the gate queue or a question open at the start never wake it. It never moves the orchestrator cursor or marks a run said; each item wakes once (`wait-pulse-seen.json`). Start it with run_in_background instead of a timed pulse prompt. |
| `settings [<category>] [--advanced] [--all] [--changed] [--json]` | Every setting from the settings registry, by category: the value, the default and where it is saved (`(you)` = queue.json, only for you; `(project)` = queue.config.json, commit it). The first line names the guards weaker than the default. Basic rows only; `--advanced` adds the advanced ones, marked `[advanced]`. In lite, the full-only rows are counted on one line per category, and `--all` shows them with the reason. `--changed` lists only what differs from the default. Read-only |
| `settings <key>` / `settings <prefix>` | One setting in full: title, group, level, the value now and where it comes from (queue.config.json, queue.json or the default of the mode), the defaults in lite and full, the values it takes, the explanation, what it protects against, what it needs (and "No effect now" while that is off), whether a value weakens a guard (with why not and what changes) and the command that changes it. A name space such as `learning.` or `readGuard` lists its rows. An unknown name names the nearest keys and exits 1. Read-only |
| `settings set <key> <value> [--i-understand --by owner]` | Changes one setting with edit `set` in the file its row names: queue.config.json keeps its form (key order, indentation, the rest of the text), queue.json is written under the lock. A value that weakens a guard (for example `secretScan.enabled off` or `gitSurface warn`) prints what the guard protects against, why not, and what changes, writes nothing and exits 1, unless you add `--i-understand --by owner`; then a `setting-weakened` row (key, old and new value, who) goes to the time log. A stronger value needs no flag. Refused from a track worktree, and the push guard denies it to queue agents. The older commands that write a setting follow the same rule through the same code: `proposals auto on` needs `--i-understand --by owner` too (also logged as `setting-weakened`), and so would `limit` or `cloud set` for a value whose row weakens a guard (none does today). `ravenseat doctor` names every guard that is weaker than its default on its `settings` row |
| `limit [<name> <value>]` | Limits: `maxConcurrent`, `maxDPlus`, `maxPerDomain`, `dailyBudget`, night window, `minFreeMemoryPct`, `allSlotsFreeMemoryPct` (the free memory at which all slots open), `silentMin` (minutes before a running track is SILENT; default 20, 0 = off), `noAgentMin` (minutes before a track marked running with no agent is NO AGENT; default 15, 0 = off) |
| `block <id> <code> [--note "…"]` / `unblock <id>` | Opens / closes a blocker reason on the task (`blocks`; one open at a time). Codes: `merge-conflict`, `merge-guard`, `merge-stopped`, `gate-red`, `context`, `quota`, `owner-question`, `track-question`, `dependency`, `no-agent`, `silent`, `other`. `merge` opens `merge-conflict` or `gate-red` when it stops in that step and closes the open one after a successful merge |
| `blockers [--days 7] [--json]` | Per blocker code: count and blocked time in the period, top first |
| `next-migr [<n>]` / `migr move <id> <block>` | Migration flow only: show or set the next number / move a task's block in the queue and its prompt files |
| `cost [--since 7d] [--max 10] [--json]` | USD per merged change for the window first (see [Cost estimates and calibration](#cost-estimates-and-calibration)), then cost per task with all its runs (track, fix rounds, continuations, reviewers, fix tasks) by cost, then where the cost went (the orchestrator session as its own line, the unknown share by its source), week over week with n, per turn against the 14-day median per agent type (the 2x warning), and cost per class (n, median, sum, build/review/fix) by start date from the measured track sessions |
| `cost --reads [--since 7d] [--limit 15] [--json]` | Only the files tracks most often read whole (a Read with no offset, limit or pages), across tracks: per file the tracks, the whole and excerpt reads and the size now, by tracks then reads. Candidates for a catalog excerpt or a split; see [Whole-file reads](../costs.md#whole-file-reads). Display only |
| `cost --context [--session <jsonl or id>] [--since 24h] [--json]` | Only the context-carry view of one session transcript (default the newest orchestrator session): per compaction period the calls, median input and the first call's input and cache write; the top 8 tool result sources by carry (estimated tokens at chars/3.5 times the later calls in the period) and their share; avoidable repeats; cost per call by context size. Display only |
| `cost --by-model [--split <row field>] [--since 7d] [--json]` | Per model (or any time log row field) and class: tasks, USD per merged task, fix rounds per task by cause, findings H/M per task; fix rounds and reviewers by their own model, with defects after merge. Read from the agents' own rows, not the config. Display only |
| `stats comms [--days 7] [--transcript <path>] [--json]` | How the orchestrator writes to you, per day, verdict first: closing-message length (median, p90, over 1000 chars), recommendations in the first 20 %, the non-technical share (median, count over 30 %), your re-asks ("explain", "full path", "forklar" and the like, typed prompts only), idle closings after a notification, and the "as recommended" share from the decision rows. The newest transcript of the project by default. Counts and lengths only, never message text. No setting: read-only and on demand, 0 tokens unless you run it |
| `calibrate [--days 28] [--min 5] [--json]` | Per class: how far the minute estimates and the cost model are off, and the suggested correction (read-only) |
| `projects`, `project <pid> …` | Projects: progress, pause, prefixes. `project <pid> --rename <new>` moves the id everywhere (tasks, focus, plan entries) and refuses a taken id; `project <pid> --delete` removes a project with no tasks, or only cancelled ones |
| `focus set <steps> [--rest fill\|wait] [--continue-when-empty on\|off]` | Focus period: only these steps are started. `--rest` says what happens to the tasks outside the steps: `fill` starts them when the focus leaves a slot free, `wait` does not start them until the focus changes, so slots can stay empty. Without `--rest` a new focus takes `fill`; an explicit `--rest` wins, and a focus already set keeps its own value (also when the board saves it without a rest). When the focus has ended (every step done, or `--to` passed), the default is off: off pauses the queue (fill starts nothing, `focus.finished_at` is stamped, and one owner question "set a new focus or continue the regular queue?" appears in Waiting on you; answering "Continue the regular queue" lifts the pause), on continues as without focus with one line. `--continue-when-empty on` turns it on for this focus; `ravenseat focus` shows which applies. A project that never set a focus is not affected. A step is `area:<oid>`, `project:<pid>`, `feature:<pid>/<name>` or `task:<id>` (one task); when a task matches more than one step, the most specific wins (task, feature, project, area) |
| `focus add <step\|id> [--at <n>]` / `focus remove <step\|id>` | Adds one step to the focus or takes one out, in place: the rest of the list and the focus settings stay as they are. A bare task id means `task:<id>`. `--at` is the 1-based place (default: last). Adding a step that is already in the list changes nothing and says so. An unknown step or task id, `--at` out of range, a step that is not in the list, no focus set (use `focus set`) and the last step (use `focus off`) are refused with exit 1 and nothing changed. One changelog entry, so `undo` takes it back. A task step whose task is done leaves the focus by `focus clean`, as any done step. `focus add` takes several steps too: they go in together at `--at`, in the given order, as one changelog entry, and a step already in the list is skipped and named. `--json` answers with one JSON line and `--expect-changed <iso>` refuses with exit 6 when the queue has changed since (the board's card actions use both). The step limit: a focus has at most 500 steps, the same sanity cap for `focus set`, `focus add` and the board's Save focus (`focus save`), each refusing with the same message ("a focus can have at most 500 steps; put a large group in one broader step ..."); it is not a setting. One board save takes at most 50 pause changes |
| `focus evaluate [--json]` / `focus clean [--dry]` | Each step as active, done-with-rests (batch queue, proposals, owner questions, QA, with a suggestion per rest) or done / takes out the done steps (history and changelog, so `undo` works; the last step stays). `receive`, `set <id> done\|cancelled`, `qa ok` and `fill` clean automatically (so the owner question about a finished focus comes right after the last QA), and the board hides done steps |
| `park <id>` / `continue <id>` | Park / unpark |
| `pause --drain [--reason "…"]` / `resume` | The queue-wide drain: no new starts (exit 15; `start --force` on the owner's word passes), the running tracks finish / bare `resume` lifts it (`resume <id>` is the fix round). See [Limits and safety](limits-and-safety.md#limits-and-safety). No setting: a command, off until the owner asks |
| `pick <id> --by "<who>"` / `deliver <id>` | A person or a separate chat takes a task by hand / delivers it |
| `diagnose` | Why the queue runs fewer tracks than it could (with suggested fixes) |
| `finding "<title>" [--detail] [--task] [--cause <id>] [--files a,b]` / `finding list [--all]` | A track reports something outside its scope: an idea in the plan register, linked to the task and deduplicated on the title ([plan-register.md](../plan-register.md#findings)). `--cause` names the merged task it is a defect of. Pulse and `show` count the new ones |
| `finding stages [--apply] [--json]` | Once, by hand: fills the stage on finding log rows written before the field, only where the source (CI, QA, a fix link, a review round, the receive checks) or the time log's gate row of the run makes it certain; the rest keep null. A dry run that counts them by default; `--apply` writes follow-up rows (old lines never change). A second run places nothing. No setting: it changes nothing unless asked |
| `finding stats [--days N] [--json]` | The catch report from the finding log and the time log (default the last 30 days): the findings per stage and per source (a row without a stage is `unknown`, never guessed); "only review", the H and M rows from review or a fix round of a task where no earlier stage was red, by class, as gate candidates; "slipped past", the CI, QA and post-merge rows of tasks whose gates were green at receive; and the silent gate commands (5 or more runs, never red) with their wall time and the time per catch of the others, to simplify or speed up, never removed automatically. Runs marked as reused are counted apart. It says what it cannot see (rows without a stage, review rows without a task, late rows of a task without a receive gate record). The Statistics tab shows the top lines. No setting: it only reads and costs no tokens |
| `finding log --source external:<name> --stage <s> --severity H\|M\|L --class <c> [--file] [--line] [--commit] [--task] "<summary>"` / `finding log --from <file.jsonl>` | Findings from a review run outside Ravenseat become finding log rows (`review:external:<name>`), masked and capped like any row, so repeats and statistics count them. The file has one object per line with the same fields (`source`, `stage`, `severity`, `class`, `summary`, optional `file`, `line`, `commit`, `task`). Every row is checked first: one half row refuses the call with one line per bad row and writes nothing. The name is kept for your statistics and never put in text an agent reads. No setting: it writes only what you give it |
| `xreview pack <id>` / `xreview import <id> --source <name> <file>` / `xreview list [<id>] [--json] [--fix-file <file>]` / `xreview judge <F-id> accepted\|false-positive\|duplicate` / `xreview list --sources [--json]` / `xreview cost <source> --minutes <n> [--usd <x>]` | A neutral package for a review you run by hand, its findings back as finding log rows, your verdict per finding, and the statistics per source with the time and cost you enter ([Reviews you run by hand](checks-and-gates.md#reviews-you-run-by-hand)). No setting: every step is a command you type |
| `doctor [--json]` | Read-only health check, one OK/WARN/FAIL line each with a fix hint: Node and the `node` the hooks find on PATH, the hooks file and its scripts, `queue.config.json` keys and types, the state files, a stale lock, half-deleted worktree folders under `.claude/worktrees/` and git worktrees whose folder is gone, branches of finished tasks, CI cost, and the safety baseline (secret files in git or not ignored, empty gates or gates that check nothing (`exit 0`, `true`, an `echo`, also behind an npm script), a gate whose program is not found on PATH (`pytest -q` without pytest; a warning, the gate is never run), no CI config, a manifest without its lockfile, `productionBranch` equal to `baseBranch`, tracked files over `largeFileMb`; offline), no daily budget set (a WARN that only recommends `limit dailyBudget <usd>`; quiet guidance hides it), and the temp folder's entries per prefix. The `settings` row names in one WARN line every guard weaker than its default (the registry's weakening rule, the same list as the banner of `ravenseat settings`), with an INFO line for what lite softens (`gitSurface`, `dependencyFiles`) and one per `protectedPaths.remove` entry; quiet guidance never hides it. The row about `disableAllHooks` in a Claude Code settings file is called `hooks-off`. Exit 1 on any FAIL |
| `tidy --worktree <path> [--execute]` | One named worktree now, for the orchestrator after a merge (FR-18): every tidy rule below except the age rule `tidy.minAgeHours`. Read only without `--execute`; with it, no question: the shared links go as links, any other link left refuses, then the folder, `git worktree prune` and `git branch -d` of its branch. Exit 1 when it stays, with the reason |
| `tidy [--execute [--yes]] [--demo] [--json]` | Merged worktrees and branches left behind. Read only by default: every worktree `git worktree list` knows, wherever it lives (not only `.claude/worktrees/`), with merged or not, clean or not, locked, and the active task that uses it; the merged `<branchPrefix>` branches with no worktree; the demo folders (`*-demo`, `*-shots` next to the worktrees); counts and size per group. `--execute` removes only worktrees that are merged, clean, not locked, used by no active task and older than `tidy.minAgeHours`, plus the merged branches with no worktree, after a y/N question (`--yes` skips it; no terminal and no `--yes` deletes nothing). Per worktree: the shared links (`sharedLinks`) are removed as links, a folder with any other link inside is skipped and named, then the folder, `git worktree prune` and `git branch -d` (never `-D`, never `git worktree remove`). Never the main checkout or the worktree it runs in. `--demo --execute` removes the demo folders by the same rules. Clean-gate copies (GOS-1) are not built yet, so they are only counted |
| `issues list [--label <name>] [--limit <n>]` / `issues import <n...> [--as task\|plan] [--project <pid>] [--dry]` | GitHub issues through your `gh` login, read only and on command only: list shows open issues and where an import would put each; import proposes each as a plan in the Inbox or a proposed task, with the issue link ([GitHub issues](tasks.md#github-issues)). Main session only |
| `changelog flagged [--all] [--json]` / `changelog fold <name> [--as "<Kind>: <text>"] [--dry]` / `changelog drop <name> [--dry]` | The release step for changelog fragments, before tagging. Merge folds a task's `changelog.d/<id>.md` into CHANGELOG.md, but leaves one that looks internal (own tests, CI, red team, a refactor, a task id left in the sentence) or is in the wrong form, with a `CHANGELOG FLAGGED` line. `flagged` lists those with their lines and the reason; `fold` writes one under `## Unreleased` as a user point (as it is, or as your own `--as` line; task ids stripped) and deletes it; `drop` deletes one that is internal work. Working tree only: you commit CHANGELOG.md and `changelog.d/` with the release ([Release notes](tasks.md#writing-to-github-issue-comments-the-batch-pr-and-release-notes)) |
| `machine [--measure]` | Cores, memory, free memory now, the capacity (the fixed estimate from RAM and CPU, the suggested `maxConcurrent`) and "now" (what free memory allows at this moment, by the queue's load rule); it changes nothing. Setup, `show`, `next` and doctor use the same two words. `--measure`, started by you and refused while a track runs: `gates --full` once, then the time, the lowest free memory and a suggestion for this project |
| `state` | Machine-readable state (exit 3 when there is nothing to do) |
| `pulse-check [--session "<name>"] [--scratchpad <dir>] [--include-owner]` | The pulse in one read-only call, for a repeated or scheduled pulse: exactly `SILENT` (exit 0) when nothing needs the orchestrator, otherwise `ACTION: <n>` (exit 13) and one line per item with the exact next command (`RECEIVE`, `NO AGENT`, `GONE` (a running attempt quiet for `limits.silentMin` whose session ended or was replaced: the app closed; the takeover says it too), `SILENT`, `START`, `RUN`, `WIRING`, and what only `orchestrator pulse` acts on: `CLOUD`, `CONFLICTS`, `AUTO-ACCEPT`, `INSPECTION`). `--include-owner` adds `FOR THE OWNER:` (open questions, finished cloud tracks waiting on a yes), never ACTION. Writes only the orchestrator marker; exit 2 on a usage error (see orchestration.md, A repeated pulse) |
| `rescue on [--every 5m] [--hours <n>] \| off \| status` | The rescue pulse ([pulse-checklist.md](../pulse-checklist.md)): `on` prints the `/loop` line and the CronCreate prompt that go through the checklist and run `pulse-check --until <end>`; it starts nothing and writes only a marker. `off` says how to stop it and makes the next tick print LOOP END. `status` says whether it runs. Unlike the away loop, the owner writing does not end it |
| `run --once [--auto-merge] [--dry-run] [--no-launch] [--scratchpad <dir>] [--json]` | One stateless headless tick for a scheduler: the pulse, `receive` of finished deliveries, with `--auto-merge` a `merge <id> --without-fill` of each review-ready task (never `--force`, `--allow-partial` or `--by owner`; a partial delivery, an open blocker or an unresolved `waiting_on` or `merge_waiting_on` keeps a task out), then `fill` (which starts `tracks.launch` unless `--no-launch`). A control file changed outside git stops merge and fill for that tick (exit 14). One tick at a time (a lock in the data folder). Exit 0 work left, 3 idle, 14 waiting on the owner, 1 error. While `tracks.launch` is on, `--auto-merge` is refused (exit 1, the STOP line names `tracks.autoMerge`): launched tracks run without the agent guards. `tracks.autoMerge` on (`ravenseat settings set tracks.autoMerge on --i-understand --by owner`, a weakened guard) lets the tick merge launched tracks exactly like in-chat ones, with no class limit; nobody sees their code before it is on the base branch |
| `undo` | Undo the last write |
| `qa` / `qa ok <id…>` / `qa deviation <id> "…"` | The QA list (split into what to look at, a manual round and auto entries) / the owner approves (and the focus is cleaned in the same write, as `focus clean`: a step with only that QA left leaves the focus, and a focus with nothing left registers its owner question now) / the owner finds a deviation (fix task `<id>-QA<n>`; from the board it runs with `--by owner`, so the decision row names the owner, as for qa ok and approve) |
| `qa evidence <id> <type>[=<ref>]` / `qa auto [--run]` | Sets the QA evidence by hand (`receive` reads the `EVIDENCE` line in `track-result.md`) / runs `qa.autoCommand` for auto evidence and closes the green entries |
| `follow [add\|log\|show\|report\|close\|extend]` | Follow-up entries: observations with a start, an end, goals, a log and a fixed report template (see below) |

### Forecast

`ravenseat forecast` answers "when will the remaining tasks be done?" in one paragraph, for example: `Focus "X": 14 tasks
left. 50 %: by Tue 4 Nov (4 days), 85 %: Thu 6 Nov, 95 %: Fri 7 Nov. Based on 31 done in the last 28 days. Expected
cost about 42 USD.` The remaining tasks are the open ones in the current focus steps (with the dependencies they pull
along) when a focus applies, otherwise every waiting, running, picked and review task; proposals, the done and the
cancelled never count. `--project <pid>` narrows it to one project. The method is Monte Carlo: each of 2000 runs draws
a day's throughput (done per calendar day in the last `--days` days, zero days included) with replacement until the
remaining count is reached, and the 50/85/95 % answers are the day counts that share of runs finished within (day 1 is
today). The expected cost is the sum of the calibrated cost estimate of each remaining task (see below), left out when
nothing in the window has a measured cost. With fewer than 5 done in the window it says "not enough data".
The throughput is the whole queue's, also with `--project`. The board shows the same paragraph in the Focus view and
in Statistics. The logic is `lib/queueForecast.js`.

### Schedule

`ravenseat schedule` plays the queue forward with the same ranking and limits `next` and `fill` use (focus steps, score,
maxDPlus, maxDb, owned-file conflicts, `depends_on`, the pause when a focus ends) on slots = the lowest of
`maxConcurrent`, the quota cap `fill` would apply and the load-aware slots. A task takes its calibrated wall time
(`estimateWall`) times the median measured actual/calibrated ratio for its class and size (class + size from 5 done
tasks in 28 days, else the class, else the model alone), never the raw minute estimate. A running task gets the time
left (never below zero; past it, "over its estimate"); an open owner question gets the median answer time (4 hours
until 5 answers are measured) and the task is marked "waits on you"; with `nightRun` off nothing starts in the night
window. What the numbers mean: a focus step's expected end is the last expected end in it, and with many tasks it is
roughly right to 25 to 40 %. What they do not mean: one task's start and end are rough (the middle half of measured
outcomes spans a factor 2.5 to 3), so they are shown relative to now and never as a promised time, and the plan holds only for the queue as
it is now (new tasks that rank in ahead, fix rounds and changes in quota or load are not in it). For when the work is
done with a spread, use `forecast`. `--json` gives every task with `rough: true` and a band. The logic is
`lib/queueSchedule.js`. With 5 or more measured tasks in the last 28 days each focus step also gets "likely by" (P85
of a seeded replay over the measured ratios) and a backtest line ("about N of 10 steps were done by the end of their
band"); `--json` has them as `uncertainty` and `backtest` (`lib/scheduleUncertainty.js`).

### Cost estimates and calibration

Minute estimates (`content_min` x the class weight) are poor predictors: in one large project, over about 830 tracks
finished in two weeks of October, the median actual/estimate ratio of cycle time was 0.33 for K, 1.39 for D, 2.00 for
D+ and 0.70 for U. In the same sample the median measured cost per class predicted cost well (median ratio about
0.97). So ravenseat estimates cost from measured cost, not from minutes:

1. **Class + size**: when the class and size bucket (S up to 30 content minutes, M up to 60, L above) has at least 5
   done tasks with a measured cost (`cost.usd`) in the last 28 days, the estimate is that bucket's median.
2. **Class**: otherwise, with at least 5 in the class, the static model for the task (fixed + content minutes x factor,
   `CALIBRATED` in `lib/logic/base.js`, re-exported by `lib/queueLogic.js`) times the class's median measured/model ratio.
3. **Model**: otherwise the static model alone.

The estimate is shown as `~$x` next to the minute estimate in `show`, `show --full`, `next`, the `fill` lines and
`info` (with where it came from, e.g. `measured, class+size, n=7`). `state` has a `costEstimate` field: the model per
class, what can start now with the estimate each, the sum, and the daily budget outlook. With `dailyBudget` set,
`next` and `show` print a **Budget outlook** line (what can start now against what is left today); the budget guard
itself still stops on measured usage only. The weekly quota forecast (`capacity`, the queue cost) and the forecast's
expected cost use the same estimate. The order of the queue is not changed: the priority still uses the minute
estimate.

`ravenseat calibrate` shows the calibration per class: n, the median actual/estimate ratio for minutes (cycle time started to
done) with the suggested weight, the median measured USD, the model's median for the same tasks, the cost correction
factor, and whether new tasks of the class are estimated from measured data or the model. The suggested weight is advice
only; ravenseat never changes the weights itself. The logic is `lib/costEstimate.js`.

**USD per merged change** is the main cost figure (`ravenseat cost`, and the first key figure in the board's Statistics):

> all measured cost in the window / the queue tasks that reached done in the window

"All measured cost" is every usage event in the time log in the window: the tracks, fix rounds, reviewers and helper
agents of the merged tasks, the work on cancelled tasks, work on tasks still open, and agents that belong to no task.
The orchestrator session is not in this figure (the agent rows cover subagents only); it is the overhead line below. Without
any usage in the time log for the window, the total is the measured task cost of the merged tasks, and the output says
so. `ravenseat cost` uses `--since` as the window, otherwise the last 28 days; the board uses its 14-day window. "USD per
content minute" is shown only as a secondary, estimate-based figure: raising the estimates (the denominator) makes work
look cheaper without anything changing, so it is not a headline.

A fix task (one with `fixes`, or a QA fix task with `qa_original`) is part of the change it fixes: its cost is
attributed to that task, and a done fix task is not counted as a merged change of its own. Without a time log, the
fallback total is the task total of the merged tasks, fix tasks included.

**Orchestration overhead** (`ravenseat cost`, `orchestration` in `--json`) is the main session's own cost, shown apart so it
never hides the track cost. The status line (`statusline.mjs`, set up by `ravenseat setup --settings`) saves the session's
`cost.total_cost_usd` per session id in `<dataFolder>/session-cost.json` and appends a `session` row to the time log
when it grew by $0.50 or more, or 10 minutes after the last row; the compaction hook and the SessionEnd hook
(`hook-session-end.mjs`) add one more row with the last reading. The rows are cumulative per session: each reading adds
its growth since the previous one (a lower reading means the counter started over), and the growth inside the window
is the session's cost there. The session total counts the subagents the session started too (as far as we know), so
their usage in the window (their transcripts are under the session's `subagents/` folder) is subtracted. The rest,
for the sessions bound as the orchestrator, is divided by the same merged changes as the headline and shown as a share
of track cost + overhead; other main sessions are listed apart. Without the status line no session row is written and
the line says so. The payload has no cumulative token counts (only the tokens in the context now), so the rows hold the
cost, the durations, the context size, the model and the quota used at that moment (`five_hour_pct`, `seven_day_pct`,
null without a subscription), so the time log keeps a history of when the quota burns.

**Flow** (`ravenseat cost`, `flow` in `--json`, the cards "Is it right the first time?" and "How much runs without you?" in the board's Statistics) counts rows that the commands append
to the time log (`lib/eventRows.js`, one JSON line each, never failing the command): `fixRound` (ravenseat resume, also when
receive or merge resumes), `mergeConflict` (ravenseat merge stopped in the merge step, with the conflicted file count),
`baseGate` (every recorded base verdict, with the skip rule and the run time), `flakyGate` (a base gate or track gate command red, then green on a rerun on the same sha; a track's has its id as `task`), `ciWatch` (each CI watch verdict), `triage` (ravenseat triage --verdict), `push`
and `load`. The figures: first-pass rate (the tasks done in the window, not fix tasks, with 0 fix rounds in `resumed`),
fix rounds per merged task, merge conflicts per week, base red verdicts, flaky gate commands, pushes per week with merged tasks and commits
per push, and the triage verdicts. **Gates run twice** (`gatesTwice` in `--json`) counts the merges after which the
base gate ran the gates again on the merge commit, with their time, against the ones the skip rule reused the track's
green run for, plus the gate queue wait (`wait_sec` on the gate rows). It reads only rows that exist, so a decision on
batching or rebasing before delivery can rest on numbers (the merge lock never waits: a second merge is refused).

**Quality** (in the same Flow view, `lib/eventStatistics.js`) measures how often work was right, from data the queue
already keeps; a task without a field counts as "nothing recorded", never as an error:

- **Right first time:** a merged task (as for first pass) with 0 fix rounds, no QA deviation, not reopened (a logged
  status change away from done) and no post-merge defect. A **post-merge defect** is a fix task that names the task
  (`fixes`, the QA fix chain `qa_original`, the base gate fix task) or a finding with `ravenseat finding --cause <id>`.
  Shown as a rate and as defects per 10 merged.
- **Owner interventions per 10 merged:** changelog entries by owner or theBoard that change the task between its start
  and done (edit, park, continue, cancel and the like; `ravenseat set` writes no `by`). The changelog keeps its last 50
  entries, so a task started before the oldest kept one is counted as unknown.
- **Autonomy:** *verified tasks per owner intervention* = the merged tasks that were right first time or have every
  defect fixed (each fix task done, no QA deviation open, not reopened), divided by the owner interventions ("no
  interventions" at 0). *Longest stretch without the owner* = the longest time in the window when work ran (some task
  between its start and its done, or delivered; an open one up to now) with no owner action: owner or theBoard
  changelog entries and undos, owner answers, hand approvals, `qa ok` by hand, a QA deviation and tasks the owner
  added. A time when nothing ran (all work waiting, for example on an owner question) ends a stretch. *Corrected
  without the owner* = the fix rounds, red done commands (`receive` and `merge` start that round with
  `--from done_when`) and base red fix tasks on the tasks done in the window that ended green with no owner action on
  that task (an owner edit, a QA deviation, or an answer to its fix-round cap).
- **Reviewer hit rate:** per reviewer type over the tasks done in the window with a cost measurement: runs, runs whose
  FINDINGS line had findings, fix rounds the orchestrator attributed to the type (`ravenseat resume --from <reviewer,...>`,
  saved in `resumed[].from` and the fixRound row) and the dismissed rest. A type with 10 or more runs and no fix gets a
  hint ("reviewer-docs: 0 fixes in 14 runs"), once fix rounds carry `--from` at all.
- **Inflow:** the tasks added in the window by source (owner, agent proposals, fix tasks, triage = tasks made from a
  finding's plan entry, other), added versus done for the last 3 whole weeks, and a hint when more came in than went
  out in each of them.

Pushes are found after the fact: `ravenseat fill` reads the reflog of `refs/remotes/<remote>/<baseBranch>`, where git writes
"update by push" with the time after every successful push (a fetch writes "fetch: ..."), and logs each new push once
(`<dataFolder>/push-seen.json`) with the batch between the ref before it and the pushed tip and the base health of the
tip. This also covers pushes the owner makes by hand. It needs reflogs for remote refs (on by default in a normal repo).

**Load history** (`ravenseat limit`): one `load` row per `ravenseat fill` and `ravenseat start`, written before the load guard can stop the
command: free memory and CPU (when measured), the slots the adaptive rule allows against maxConcurrent, the running
tracks, and the guard's reason when it limited or stopped (exit 7). `ravenseat limit` shows the last 7 days: how many times
the slots were limited and by what, how many stops, and the latest ones.

**Cost per task, all runs** (`ravenseat cost`, `perTask` in `--json`) is one row per task, most expensive first: the first
track, the fix rounds and continuations (`ravenseat resume`, logged as `<id>-r<N>`), the reviewers, and the fix tasks that
point to it, with USD, tokens and the number of agent runs. A task measured at `set <id> done` uses that measurement
(it already holds its rounds and reviewers); a task without one (open, cancelled) uses its usage in the time log, and
the row says so. `--since` keeps the tasks with activity in the window, `--max` the number of rows.

**Build, review and fix round.** `set <id> done` (and `cost measure`) stores `cost.phases` `{ build, review, fix,
fix_rounds }` and a `phase` per agent, and the measurement line ends with the split. A reviewer is review; a
`<id>-r<N>` agent is a fix round unless `resumed` records round N as a `context` continuation; the bare track agent is
build, except its growth after the first receive (`t_receive`) when it had stopped before it: the same agent continued
with SendMessage, one fix round. Per agent the measurement also keeps `turns`, `output_per_turn`, `thinking_tokens` and
`thinking_per_turn` (left out when the transcript does not report thinking) and `cc_version`. A `WARN` line follows
when an agent's output or thinking per turn is over 2x its agent type's 14-day median (n at least 5); it never stops
anything. The per-class lines and `--since` count tasks by their start date (`by: "started"` in `--json`). See
[costs.md](../costs.md#reading-a-change-in-cost).

### Auto-accept of proposals

Default off. With it on, a proposal that fits the owner's rules is approved by the queue itself, through the same path
as `ravenseat approve`: when it is added (`ravenseat add`) and, for older ones, at every `ravenseat orchestrator pulse`. Each one gets a
remark and a row in the log (`auto_accepted` in queue.json, the last 200), and `ravenseat proposals undo <id>` puts it back to
proposed as long as it has not been started; an undone task is never auto-accepted again.

- `ravenseat proposals` shows the rules and which proposals fit them now.
- `ravenseat proposals auto on|off [--classes K,U] [--max-estimate <min|none>] [--max-value <1-10|none>] [--i-understand --by owner]` sets the rules in
  queue.json (`proposals.autoAccept`), which win over the config default (`proposals.autoAccept` in
  queue.config.json: `{ enabled: false, classes: ["K"], maxEstimateMin: 60, maxValue: null }`). The estimate is
  content_min times the class weight. Switching it on from off weakens a guard (agent proposals start without you
  seeing them first): without `--i-understand --by owner` the command prints what the guard protects against, writes
  nothing and exits 1, and from a track worktree it is refused. With the flags it is written and logged as
  `setting-weakened`. Off, and the other rules while it is on, need no flag. The board's switch asks in its own dialog.
- `ravenseat proposals log [--json]` lists what was auto-accepted, newest first.

The hard rules no setting overrides: never class D or D+, never a task with `waiting_on`, never one with a legal or
owner label (`legal`, `lawyer`, `owner`, `owner-task`, `privacy`, `dpia`, or any label starting with `legal` or
`owner`) or linked to a plan entry with open legal points, never one that owns a protected path (`protectedPaths`,
the merge guard's list, also through a folder it owns as a whole), and never one whose auto-accept was undone. The
board's gear has the switch, the rules and the log with an Undo button per row. The logic is `lib/queueProposals.js`.

### Follow-up entries

A follow-up entry (`F-…`) is something to watch over a period: an internal test, a trial after an owner decision, a
variable to measure. It lives in `<dataFolder>/follow.json` (under the queue's lock), not in the memory or the
handover note.

Follow-up entries are off by default: turn them on with `"features": { "follow": true }` in `queue.config.json`.
While off, every `follow` command answers "Follow is off (features.follow in queue.config.json)." with exit 0.

```json
{ "id": "F-AUTOCOMPACT", "title": "Trial of automatic compaction", "why": "Is anything lost?",
  "start": "2026-10-08", "end": "2026-10-15", "owner": "orchestrator",
  "goals": [{ "name": "losses", "how": "read the handover note after each compaction", "expected": "0" }],
  "close_action": "ravenseat compact manual" }
```

- `follow add --file <json>` adds it (status `active`), `follow log <id> --text "…" --value name=x` logs along the
  way, `follow extend <id> --to <date>` moves the end, `follow` lists and `follow show <id>` shows one.
- From the end date (the machine's local calendar day) the entry is `to-report`: `show` and `orchestrator pulse`
  print TO REPORT until `follow report <id>` writes `<dataFolder>/follow/<id>-report.md` from the fixed template
  (Question, Setup, Measurements, Findings, Deviations and losses, Recommendation, Owner decision).
- `follow close <id> --decision "…"` (or `--cancelled`) records the owner decision, writes the report again with it
  and prints the close action. The command never runs the close action itself.
- The board shows the entries read only at `/follow`.
