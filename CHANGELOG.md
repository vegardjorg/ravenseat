# Changelog

All notable changes to Ravenseat (called `cq` up to 0.8.23, and claude-code-queue before that). The version is in
`plugin/.claude-plugin/plugin.json` and `package.json`.

## 0.38.0 (2026-12-31)

### Fixed
- A yes to a numbered list of proposals no longer counts for the list when a question follows it as a block quote or starts with inline code.
- Stopping a run, or a step that hits its time limit, never ends another program that got the process number of one that had ended; when `ravenseat run stop` cannot tell whose the number is, it ends nothing and says so.
- Explain, start and fill name the full limit instead of a shared file when the limit is the cause; undo of the Codex setup works from a shell that writes the drive letter another way; a restore before init compares private paths with the real data folder; the board starts reg.exe less often when it looks for agy; and an & in the PATH of a Windows machine no longer cuts the PATH shown in an error
- When you ask for a copy of a file, such as a video to your desktop, your main session can now make it with one plain `cp -n` to a place outside the project instead of being told to use Read and Write.
- A plain yes now opens a merge when the question names the task and `--allow-guard` and gives a reason after it, as in "May X merge with --allow-guard, raising the limit?"; a question that names two tasks holds.
- On the board, an auto-accept cap that is not a number ("60 min") gives an error and no longer removes the cap, and an answer to a question whose choices changed after the card was drawn is not saved: the card asks you to look again.
- Packing tasks that are in the focus no longer pauses the queue, a handover.json that does not parse is kept as a copy before the next write, and a finding reported again after it was dropped or fixed shows as new.
- A merge stops and names the key instead of dropping a translation text the task changed, the newest build round's report counts after a change of client, and a single edited control file is named in the warning.
- Updating a copied-in install (`node scripts/install.mjs <project> --overwrite`) keeps your own lines in `CLAUDE.queue.md` and `docs/queue/`, and names each file it replaced; `ravenseat machines stop` also works after the time limit when the machine never answers again.
- A finding kept for later or marked COVERED leaves the not triaged list, combining two findings keeps the data of both, `follow close` keeps the assessment written in the report, finished tasks are archived in groups, and older changelog months are no longer removed early because the newest ones are large
- The board's edit form keeps values changed elsewhere, an undone automatic project stays undone, limits save without building the statistics, long missions are accepted, an answer given between two waiters wakes the next one at once, and explain names a hold or another client as the reason.
- A plain answer passes the first time: "yes to 2" is for question 2 only, "yes, merge it", "approved" and "ja gjør det" open the merge you were asked about, "as recommended" counts the advice above the one question, and a line with two commands in it is no longer said to name no task.
- An update no longer brings back a setting you removed or a conflict you resolved, setup proposes the checks of projects in subfolders and leaves out scripts that change files or never end, and a new round of a task starts on a machine where the last one left files.
- Your "push" now lets a push through in `push.mode` threshold below `push.minTasks`, a commit message or a search that only mentions `git push` no longer waits for your answer, `guards.promptShape` off now turns off every shell shape stop, and a read or an edit starts one hook process less.
- The Issues page opens in demo mode and keeps your dismissed issues when the repo name changes capitals, a plugin update says when it starts to fetch issues, and the board's state no longer holds hook commands.
- After a held push, your override word alone lets the same push through on the first retry; with more text in the message, the session answers you first. It opens a push that push-check blocks only when that was the reason you answered, and for the base branch it uses up the "push" you wrote before it.
- A yes with a number taken away ("yes to all - 2") approves nothing by itself, a quoted question after a list is seen, `explain` agrees with `fill` when a task waits for triage, and a failed start on another machine leaves no wrong mark.
- A gate run whose commands changed tracked files no longer lets a merge, a batch merge or the background push through, and never marks the base green; the message names the files.
- The morning brief tells when nothing ran for 30 minutes or more and why, such as "waiting on you" with the questions, and says "not known" when the log cannot tell.
- A plain search for a text such as "function gh" no longer stops with a question about a GitHub write
- The morning brief shows a stop also when an agent was cut off earlier the same night.
- The check of an issue uses Claude Code's structured answer, so a judged issue no longer stays unchecked because of the form; a task from an issue gets files only when the check says the problem is real, and a title that changed while it was read is marked as changed.
- A task whose merge waits on a "Merge it / Change it" question is merged automatically only after a clear yes; after "Change it" or any other answer it waits for a fix round with a new commit, or for "Merge it" as the answer.
- `ravenseat cost` and `ravenseat schedule` answer much sooner on a large queue, with the same numbers.
- The plugin `team` holds up when things go wrong. A colleague's wrong clock no longer turns off the overlap stop, started tasks come back after the shared list was set back, `team leave` works when the list is gone, `team join` refuses a repo that is used for something else, and `team status` gets the newest list first. When someone has been silent for a day, the others can drop or reassign what they had started. A task you start in your own queue now goes into the shared repo with its description as well as its title, with known secrets masked, and both stay in the repo's history.
- A saved task edit on the board no longer fails when only another task changed meanwhile, a review finding at the place of a closed "no test" finding is shown, `bundle-size` measures the built bundle when only empty files are committed, and `playwright-check` hides a password in every form an address or JSON writes it
- With `autonomy.transitions` on, a partial delivery and one with an owner question are received automatically too, a receive that does not start says why and what to run, and neither delivery merges automatically before the rest or the answer is in; when a track's reply and its report differ, `receive` goes by the one of the branch tip, else the stricter one, and says so
- `proposals` says why each proposal waits for you while auto-accept is on, a low finding closes by itself only when its whole text asks for a test, `bundle-size` measures the built bundle when only dotfiles are committed, and `playwright-check` also hides a password as the URL class writes it.
- The failure file of a red CI run names the failed tests also when the log is in colour.
- `git grep` with a number before `-O` (which starts a program) is no longer read as a plain search.
- A test run started with `ravenseat heavy --now` ends after 20 minutes, so a test that loops for ever cannot hold the machine.
- A mission's read-first list holds the files the task works on, not files that only a brief or the catalog text names
- The list of open review findings prints each closing command once, and the one with --fixed-elsewhere for a finding that no commit after its review names
- A failed test is no longer called a CI outage because its log holds a word such as "billing", a full gate run cut short by `gates.failFast` can no longer be repaired by a delta run, and `git push --dry-run` no longer uses up your "push".
- A merge no longer stops on files it did not resolve itself, a failed `fill` no longer skips the merge's record, rest task and cleanup, a long run is no longer ended or called lost because the computer slept, `ravenseat prepush` ends everything it started at its time limit, a gate run whose commands changed tracked files no longer counts as proof, and `gateEvidence.external` now needs a green push run, as the CI check does.
- `start` with several ids and no `--machine` says so and starts none, `undo` names the first changed file in full, the CI fix task and the client status say what really stops or needs a restart, and a handover file that cannot be read is named after a compaction.
- A task that owns the `db/migration` folder gets the database rules in its mission.
- The check mark for a message you send while the session works now also says "Message received", and no longer goes missing when a background job ends at the same moment.
- Long plan names stay inside their card on the priority map, and the Plans overview no longer says nothing waits on you when plans need a decision.

### Added
- Your agent tells you in the chat when a newer Ravenseat is out, at most every 12 hours until you update or hide the version, and the morning brief has a line about it. The check on GitHub is made every 12 hours, and a copy installed with `node scripts/install.mjs --user` now gets update steps that fit it.
- An Issues page under Plans on the board, off until you turn a source on: open issues from GitHub and from plugins in one list, where Make task and Make plan only propose, each source with its own fetch interval; the GitHub timer now fetches once a day by default instead of every hour, and plugins can be a source of issues.
- When a guard holds a step, answer `override` in the chat and that one step goes through, once; pick your own word on the board (`approvals.overrideWord`).
- A short project direction in `docs/queue/direction.md`, drafted by an agent or written by hand on the Issues page; only the text you approve is used when wishes are assessed (`ravenseat direction`).
- The plugin `team`, one shared list of tasks for a small team, with who is responsible for each, kept in a private git repo you share. It is off until you turn it on, and it is new and tried by few.
- The page Team on the board, for the new plugin `team`: who waits for you, overlaps, and the shared tasks by responsible person. The guide for two people is in `plugin/docs/team.md`.
- A model can check each fetched issue against the code and say on the Issues page what it is and where, off by default (`issues.check.enabled`). It can only read, in a copy of your tracked files.
- Teams with a protected main can have each finished task delivered as its own pull request: set `merge.deliver` to `pull-request`, and `ravenseat merge <id>` runs the checks, sends only that task's branch and opens one ready pull request. Off by default.
- With the check of issues on, the Issues page also says once a day which wishes fit the project and which issues may be the same, and a task from a checked issue is built from a text you see in full before your yes
- With `merge.deliver` set to pull-request, `ravenseat merge <id>` finishes a task once its pull request is merged on GitHub (merge, squash or rebase), and puts the shared-file lines a task asked for on its branch, tested, before anything is sent.
- With the plugin `team`, a start that touches a colleague's started task stops and says who has which file and since when, and a task a colleague gives you comes into your queue as a proposal. `ravenseat team allow <id>` starts a stopped task anyway.
- With `merge.deliver: "pull-request"` the queue follows its open pull requests by itself: a merged one finishes its task, red checks, requested changes or a conflict give one ready fix round, and the card on the board shows "PR #12" with what it waits for. `ravenseat pr follow` asks GitHub at once.
- You are asked before a part of what you approved is left out. A serious scope-drift finding stays open with one ordinary question (keep it as delivered, or fix it), and only the merge of that task waits for your answer.
- Each issue source on the Issues page has a Security check switch. Turn it off for a source you trust, such as a private repo with only your team, and its issues are read directly: no check, no mark, and Make task puts the issue's whole text in the proposed task.
- The `linear` plugin also lists your open Linear issues on the Issues page, once a day and with no label needed. An issue never becomes two tasks, whether you label it or pick it on the page first. If you have the plugin on already, the guide says how to update your copy.
- You can give tasks types of your own, each on top of K, U, D or D+ (`taskTypes`, `ravenseat types`, `--type` on `add` and `edit`). For now a type is stored, checked and shown and gives a new task its class; a mistake in one is a single line and never stops the queue.
- The core can follow an agent that speaks the open Agent Client Protocol (ACP) as a builder or a reviewer, with its model and effort set before the prompt and a later change said when it ends; no client uses it yet.
- A task type of your own now decides which client, model and effort build its tasks, and can add text to their mission; what a task says itself still comes first, and `fill`, `start` and `info` say what came from the type.
- Choose the effort for each kind of work, reviews too, beside its client and model, on the Routing tab or with `ravenseat route <kind> <client> --effort <level>`.
- OpenCode can build, review and do triage when you choose it, for one task or for a kind of work. Not yet tried with a real OpenCode.
- Grok can build, review and do triage when you choose it, for one task or for a kind of work. Not yet tried with a real Grok.
- Several projects on one PC can share one limit on running tasks, in equal parts, with the new plugin `fair-share`. The guide is in `plugin/docs/fair-share.md`.
- Use a coding agent of your own that speaks ACP (such as Gemini CLI, Goose or Cline) for tasks, reviews and triage: add it on the board or in `queue.config.json`. Not yet tried with a real one.
- OpenCode, Grok and an agent of your own can do the external review when you name them (they have no sandbox), and one agent for it can have a model and an effort of its own (Routing tab, or `ravenseat route adversarial <client> [model] [--effort <level>]`). The company of OpenCode is read from the model's name, and the result says when it cannot be told. Not yet tried with the real programs.
- A task type can choose its reviewers, each with its own client, model and effort and whether it can stop the merge, and its own gates.
- The same reviewer can review a delivery twice, for example on two providers. Give a review step of a task type a `name`; the merge waits for both reports, and each finding says which of the two it is from.
- A plugin can bring task types and reviewers of its own. The dialog when you add it names them, your yes covers them, and an agent file that changes needs a new yes. The model decision of a plugin can also choose the client.
- Your own task types can be made, copied, changed, turned off and deleted in Settings on the board, with who builds, who reviews and which checks run, a new reviewer can be made there from a text, and the type can be chosen, seen and filtered on tasks.
- A task type of your own can make a task by itself after a merge or on a schedule, as a proposal unless you let it start on the board, with one open task for each trigger and at most 3 a day.
- Choose which folders git leaves out, such as your notes, also go in the private queue backup, on the board or with `ravenseat backup folders`.
- A task made from a Jira or Linear label has the issue's address, as a link on its card; the plugin `jira` lists your project's open issues on the Issues page; and `ravenseat jira check` and `ravenseat linear check` say if your setup works
- Add task and Edit on the board take the files a task may change and what it waits on, Edit takes the title too, and the card on an empty board has the Add task button first.
- People on one project can share folders that git leaves out, such as notes, both ways through the team's private repo: `ravenseat team folders`. When two change the same file, both versions are kept.
- Take Ravenseat's setup out of a project again with `ravenseat setup --undo`: it lists what goes, `--apply` does it, and your queue and everything you changed stay.
- A track sees its minutes used against the estimate ("Time: 42 of about 90 min") in its own precheck, heavy, show and prepare-track calls.
- `ravenseat plugins enable` asks about the powers a plugin wants and does not have, and lets `fair-share` and `team` decide the number of tracks or the task order, so you no longer edit `queue.config.json` by hand. Without a terminal, `--may` and `--decides` do the same, and `plugins pair` offers the missing power.
- The queue backup also holds the fetched issues with your marks and checks, the log of what was posted to GitHub, the approved project direction and the false alarms of the secret scan, so a restore knows them; a backup that is on already says so once, and an issue source you had trusted without a check is checked again until you choose it again.
- The folder list under Backup on the board has a tick, Share with the team, once the project has joined a team. Folders your colleagues offer are listed there too, to receive with a tick.
- A task that adds more test lines than it has room for (half of its new code lines, at least 100, plus 40 per fix round the limit did not start itself) gets one warning in the precheck and at `receive`; `testWeakening.room` set to `stop` sends it back instead, and `off` turns the count off.
- The guide shows how to keep several windows open: one runs the queue, the others design, research or do one task.
- With the CI watch on, the queue tells you once when a scheduled CI run on the base branch is red, with the names of the failing tests. It stops no merge and no push.
- `ravenseat doctor` and `ravenseat instructions` warn when Claude's memory index (`MEMORY.md`) is too long to load in full.
- The Telegram, Slack and Discord plugins say in one short message when a task is ready for review, when a merge or CI is red and when the queue is idle; Slack and Discord also name proposed tasks, and `ravenseat telegram check` says which bot your token belongs to (not tried live yet).
- When `RAVENSEAT_PROJECT_DIR` names another project than the one a command works on, one line on stderr names both folders.
- A new task without a type gets the first of your own task types that fits its labels or files, an issue label can name a type, and `push.ciFixType` sets the type of the CI watch's fix task.
- A short page on using Ravenseat in VS Code, with file links from the board and ready tasks.
- The secret scan recognises xAI API keys.

### Changed
- In Codex and Antigravity a branch in `push.allowBranches` goes on any "push" of yours under 24 hours old, as often as needed. A search for the names of commands that end a process is no longer stopped in the main session. The Routing tab and `ravenseat route` say that one client is enough.
- When an unfinished delivery comes in again, reviewers read only what is new since their last review, with the findings that are still open.
- An edit, a cancel or a decline on the board shows at once with a "Saving …" mark and is saved in the background; a refused save puts the old value back, says why and keeps what you wrote.
- The ntfy plugin pings your phone soon after each new question, not once an hour, and once when the queue is idle; without the text setting it still sends only counts
- The page-shots plugin puts before and after side by side on one page, bundle-size adds up a folder or a pattern and builds both sides when you set `BUNDLE_BUILD`, playwright-check gives the first line of each error and saves the report, and notify-sound says when it played nothing.
- The small plugins say more. `jira-sync` and `linear-sync` give the service's own reason for a refusal, `diff-hygiene` finds conflict marks and debug lines in Python, PHP and Ruby and leaves out the paths in `DIFF_HYGIENE_IGNORE`, `migration-safety` reads Laravel, `commitlint --block` names the commits, `bootstrap-codegen` also runs `codegen` and `generate` scripts, runs a script (`openapi` too) only when it is made of generators it knows, and no longer lets two tasks overwrite each other's Prisma client, and the example task type picks a task by its paths.
- The `ntfy-owner-needed` sample no longer ships, since the `ntfy` plugin does the same and more. A copy you have turned on goes on working, and `ravenseat plugins` says how to change over
- Tracks and reviewers ask for fewer tests: an existing test, a command or a lint is proof enough, a low finding that only asks for a test closes by itself, and removing or joining tests can close a test finding.
- The `notify-discord` and `slack-queue-idle` samples no longer ship, since the `discord` and `slack` plugins do the same and more, with more setup than a webhook address. A copy you have turned on goes on working, and `ravenseat plugins` says how to change over. The old scripts are in `legacy-plugins/` in the repository
- The optional Documents, Legal and Launch pages in Plans, `plan doc` and their settings are gone; what you saved stays in `plans.json`, and an old config still loads.
- The `linear` and `jira` plugins can now also make an issue for each new task, off until you set `LINEAR_CREATE=on` or `JIRA_CREATE=on`. The `linear-sync` and `jira-sync` samples no longer ship: a copy you have turned on goes on working, and the plugins use the links it stored once you turn it off
- Tracks and reviewers read shorter instructions, with each rule said once and one route for a file a track does not own.
- With several chat windows open, an extra one says what it can do, a chat that takes over the queue names the one it took it from, a second answer to a question shows the first and replaces it in the mission, and reviewers or agents printed before are named as such.
- With `ownerQuestions.ack` set to `receipt`, each message you send gets one short reply that ends the turn, while agents and merges go on in the background.
- A plugin that only sets the number of tracks no longer keeps tasks that change the same file apart; one that sets the order still does.

### Hardened
- When tasks are delivered as pull requests, a possible secret goes to GitHub only on your own fresh answer in the chat, also with the permission groups off, and a "yes" or "ja" to "is it a false alarm?" is enough ("ok" is not).

## 0.37.0 (2026-12-29)

### Added
- **Many tasks on several machines:** `ravenseat start <id> <id>... --machine <name>,<name>` sends your code once to each machine and then all its tasks in one go, to all machines at the same time. Each works through its own list, also with this computer off, and a cut connection sends only what is missing. `ravenseat machines limit <name> <number>` sets how many run at once, and a machine that runs more gets more of them. They do not count in `maxPerDomain` here. Tried with containers over SSH, not yet on real separate machines. If a project has its own copy of the machines plugin, update it to 1.5.0 (the command says how), and run `ravenseat machines add` again for machines you already use.
- Tasks that wait on another machine start from your newest main, `edit` and `set` say when a machine still has the old task, and a conflict with main is found when the work comes home, before tests and review.
- A Windows 10 or 11 PC can be the other machine for `ravenseat start <id> --machine <name>`, with the same commands as a Mac or Linux machine; not tried over a real Windows SSH server yet.
- A queue session in Codex compacts at 200,000 tokens after `ravenseat setup --client codex --apply`, and the Antigravity builders and reviewers Ravenseat starts at 300,000; setup prints the line for your own Antigravity session, and a limit you have set is kept.
- When external review confirms the same kind of fault twice and a program could find it, the list says that a check could be worth it, with both places.
- `ravenseat add` and `edit` warn when a mission asks an agent to run a queue itself, for example from add to merge in a throwaway project, and say that the orchestrator must run it.

### Changed
- In push mode `owner` your word is enough for a push, also of one named commit or branch: a docs change on top of a commit CI proved needs no new run, a missing proof is one line, and a red check asks once. The main session may also cancel a CI run.
- The CI setup Ravenseat suggests always cancels replaced runs and skips text-only pushes, and says when to leave the filter out so a required check on a pull request does not wait forever.
- A failure that repeats in the gates or CI no longer becomes a task for you to approve; the Checks tab still counts it, and the task that fixes a red CI names the earlier commits that failed the same way. `ravenseat inspection snooze` is gone.
- Agents write fewer tests: the mission and the tests reviewer now say when a test is needed and when not, and the reviewer may name tests to remove or join.
- `show`, `state` and `decide` read the time log once per run, and `receive` starts fewer git processes, so they answer sooner.
- `ravenseat machines sync` says how many commits came home, to which branch, and when the task is ready for review.
- A track's mission names the files other running tasks hold in the same area, and `ravenseat info <id> --field` with an unknown field lists the fields the task has.

### Fixed
- A task on another machine comes home at the next try also when the program that followed it here was ended and Windows gave its process number to another program. Before, nothing followed it for up to ten minutes.
- Plain searches, PowerShell that only reads, long quoted queue texts and `npx --prefix <folder>` in the same repository no longer stop in the guard, queue agents may run the views that write nothing and `--help` of any command, and `heavy --now` takes `node --test <file>`, `--silent`, `--disable-console-intercept` and `--testTimeout=<n>` and names the word that stopped it.
- A plain yes such as "as recommended" to a numbered list of proposals now covers every item in it with one `decide` call, which ends with one line per recorded answer; a held call prints the whole command to run, and a newer unread message from you is named as the cause instead of you being asked again.
- Codex and Antigravity can be chosen in Routing and for the external review right after they are installed, and Ravenseat starts them from where they were found, without a restart first.
- `ravenseat explain`, `start` and `fill --ids` name the shared file and the task that holds it when that puts a waiting task behind the others; `cancel` with two ids says that it takes one; and the hint to use `ravenseat heavy` puts `NAME=value` where it works on Windows too.
- The status line, setup and the gates also work when a folder is reached through a link, as macOS temp folders are.
- `ravenseat edit --bonus` no longer warns that the text you added is a failure path without a test.
- The list from an external review says "in two reviews" when both found the same place, and names a second place first when there is one; `show` reads the time log once also when it looks for stuck tasks.
- Other machines: a task sent alone starts from main as it is now, one that failed to start can be started again, a loose file there takes no place, and `start --machine` takes task ids after its options and says so when there are none.
- A plain yes to a list with an open question in it no longer answers the proposal beside it, a command behind a line break in double quotes is read like any other, and with Codex or Antigravity a yes to a push of a named branch now lets that push, and only that one, go out.

## 0.36.0 (2026-12-28)

### Added
- **Codex and Antigravity can each run the whole queue, with no other client on the machine:** they lead, build, review, merge and push. Both ran a small queue from takeover to merge in a live round. Install with `node scripts/install.mjs --user`, then `ravenseat setup --client codex --apply` or `--client antigravity --apply`; both have `--undo`.
- Your yes and your "push" in a Codex or Antigravity chat count as they do in Claude Code. A forced push, a secret or a red run still stops the push.
- Builders that Codex or Antigravity start run with full access in a worktree of their own, their work is committed and received by itself, and a run with no answer, no sign-in or no quota left is never taken as done.
- Choose which client and model builds, investigates and reviews, for all tasks or for one: the Routing tab on the board, or `ravenseat route`. A spare client (`ravenseat route spare codex`) takes new tasks when another has used 90 % of its quota.
- `ravenseat capacity` shows how much quota each client has used and when it resets. A queue led by Codex or Antigravity waits at a usage limit and goes on after the reset.
- `ravenseat open-codex` lets the queue wake an idle Codex session when there is something to do.
- **Tasks on another machine** (plugin `machines`): `ravenseat machines add <name> <user@host>` sets up a Mac or Linux machine, and `ravenseat start <id> --machine <name>` sends a task there. It goes on when the connection drops, its commits and report come home by themselves, and they are merged only after your own yes. The agent there runs with full access and without Ravenseat's guards. Tried on Linux in a container, not yet on a real second machine.
- The board shows your other machines: load, free space, the task each runs, its last steps and which clients are signed in. A plugin can now have a page of its own on the board.
- **Backup of the queue, plans and missions** to a private git repo of your own: `ravenseat backup on <repo>`, or Settings > Git & Push on the board. It works with every client and is off until you turn it on; setup offers it. Keys it knows are masked, and a public repo gets nothing.
- `ravenseat backup restore <repo>` brings them back on a new computer. It shows what it found and where it goes first, and keeps a copy of what it replaces.
- **External review:** another provider's model reads finished work with fresh eyes, when you ask for it or every few commits. With only one client, that client does it. The findings are checked before they become proposed tasks. Nothing is sent before you turn it on, and it says which company gets the code.
- An adversarial review can also start before a push, on a changed plan, on an investigation report or on a class D+ task. Each has its own switch in `adversarialReview.starts`, all off by default, and a finding never stops a push.
- With your yes in the chat, a session led by Codex or Antigravity posts an issue report, draft pull request or draft release to GitHub, one post per yes. When a sandbox hides its programs, you post from your own terminal.
- See one feature at a time: `push-check --feature <name>` says if it is done and what else a push sends, and push-check lists the merged tasks by feature with what is still open. `pr --name <name>` gives each delivery of a day its own pull request.
- The whole discussion about a task in one place, with the plan, the findings and what was decided: the Discussion fold in the task panel, or `ravenseat info <id> --discussion`.
- Keep the agents out of files you work in yourself: `ravenseat pick --area "src/auth/**" --until tomorrow`.
- The board says in one line how many tasks are being built, wait for tests, can merge, need you or can start.
- `ravenseat doctor` says if each client you use is signed in, with the command that signs it in.
- `ravenseat edit <id> --file <json>` changes a task from a file, so a long text needs no quoting.
- `ravenseat wiring <task> --apply` names the test files it changed, with the command that runs just those.

### Changed
- **Already use Codex?** Run `ravenseat setup --client codex --apply` again and approve the hooks once more. The old hooks did not run on Windows, and the old rule file forbids every push. With Antigravity, run `ravenseat setup --client antigravity --apply` once too, for a longer time limit on a busy PC.
- A `clients.codex.autoLaunch` you saved as on now starts Codex tasks of every class with full access to your machine, not only read-only investigations. Turn it off if you do not want that.
- Your own "push" also sends a release tag whose commit is already on the remote main, and your yes is enough to publish the GitHub release of a tag that is out.
- A commit with a green CI proof can be pushed also when a later merge has moved the base on, so a merge during a CI run costs no second run.
- More tasks run at once: a file two tasks share is no reason to wait, a fix round frees its slot as soon as it delivers, and a review task that only waits holds no slot.
- A typo-size change you ask for is fixed in the session at once, without a question and without a track.
- Fewer questions: two questions about the same gap come one at a time, and a held step says when a plain yes to a question that names it is enough.
- Less repeated review work: after a merge of the base branch or a small commit, reviewers read only what is new, and adding a file the plan review asked for keeps that review.
- A finding closes when a commit of the fix round names it by its short code (`L1:...`) and changes its file.
- After an owner answer, `ravenseat wait` names the answered questions and `ravenseat resolutions <id>` prints only those.
- `ravenseat issues import` says when an issue's description is not kept, and that `--with-body` keeps it.
- When commits you made yourself hold a push, the push verdict calls them yours, and names the author of anyone else's.

### Fixed
- Fewer false stops: commands with an apostrophe, a line of code or the word push in quoted text, PowerShell lines that only read, and reading your saved answers are no longer held.
- A short yes to a plain merge question counts after the merge guard stopped that task, and a refusal says what the question lacked. A held write names a way that works.
- A fix round question closes by itself when every finding it asks about is fixed, and it is registered also when the task id is long. A MEDIUM or HIGH closed any other way still waits for you.
- A missing test or a LOW finding starts a fix round instead of a question to you.
- A security design question about something other than a guard file recommends making the change.
- A finding closes when its own reviewer says it is fixed, also when two reviewers raised it, and a HIGH that a review of a newer commit still finds stops the merge again.
- A finding reaches the fix round with up to 900 characters, so the fix at its end is no longer cut off.
- A reviewer that could not read the change counts as missing and not as a clean review, and an answer in a form the queue cannot read is asked for once more.
- No commit is left unreviewed when a fix round starts before every reviewer has reported.
- A builder that crashes is named at once with a short reason, and one with uncommitted work is resumed. A quiet track that waits for you to approve a call gets no second agent.
- A line a track asks to have added after the merge is not cut at a backtick inside it, is refused when it can be read two ways, and closes when the branch already holds it.
- `ravenseat status` says when a builder has delivered, with the next command, and the pulse does not repeat it or call a long `ravenseat heavy` run stuck.
- Push-check, diff and the board say "could not count" when git cannot count commits, and push-check is then never READY.
- After a merge that reused a green gate, no extra full gate starts, and the board says why the base is unverified.
- A merge that starts no new track prints every check to start, not only the last one.
- `finding show`, `plan show`, `info` and `question` print the entry and change nothing.
- A GitHub issue keeps its link through imported plans, merged packs and the archive.
- A task's changelog line goes in the changelog your project already has, and no precheck runs on your PC when the quick gate runs in a container.
- A Python project starts with no node_modules link, a ruff gate that changes no files and its pytest line, and a mission file the queue may not read stops `add` with the reason.
- A project with Ravenseat copied in gets the docs its skills and agents point to; an older copy gets them with `--overwrite`.
- `init` and setup add the same `.gitignore` lines, now with `CLAUDE.local.md`, and doctor names the first private file git would take.
- The team preset allows the branch `ravenseat pr` pushes, and setup suggests a push mode from your typical push.
- On macOS, a gate that works hard without output should no longer look stuck (not yet tried on a real Mac).
- No stop command is printed for another program that has the pid of an old Ravenseat run.
- A conflict check where git failed is tried again on the next run, and an owner action during `ravenseat wait --pulse` no longer ends a step midway.
- A CI red whose watch was only started again is called "rechecking", not "fixed", and the line about a large session log says what it costs.
- Setup for Codex or Antigravity no longer offers a check of Claude Code's own files in a project that has none.

### Hardened
- The push guard also reads the command given to `ravenseat bisect --cmd`.
- A hook set in git's own settings (git 2.54 and newer) is seen when Ravenseat checks whether hooks changed during a run.
- A push in another repository than the project's needs you in a Codex or Antigravity session, and a builder or reviewer never pushes on your word.

## 0.35.1 (2026-12-26)

### Fixed
- On Linux and macOS, receive finds a track's report in the data folder after the temp folder was cleared.
- The board's statistics, timeline, plans and "Since you left" follow a repaired, deleted or damaged month file of the archive at once.
- A task you add from a chat always waits for your yes, a note about one issue no longer shows Jira or Linear as down, and the Telegram and Slack plugins send only to the services' own addresses.
- A track's result is written only in its own work folder and is kept on Linux and macOS too, an old scheduled prompt no longer hides your answer, and a damaged archive month is named without its local path.
- A Codex or Antigravity session can run harmless `find. -exec`, `xargs -I {}` and PowerShell `else {... }` lines with a flag such as `--update`; the setup guard no longer stops them when the program is written out
- You answer a fix round question once: it is registered when the last reviewer has reported, no longer only when the round is started.
- The docs now match the product on what setup commits, what a merge status means, what happens when a guard fails, `guards prove`, screenshots, and the Linear and Jira plugins.
- A PowerShell line that only reads, keeps a value in a variable and shows it in a string no longer asks for your approval.
- The session that runs the queue keeps its role, and gets the full resume text, when it is compacted after a pause of more than 2 hours.
- Fill no longer warns about low parallelism when merges take the remaining slots, says a full queue in one line, and the owner reminder gives a recommendation for each question it names.
- The automatic push after each merge keeps going by itself: it retries after a network outage of any length, syncs and gates when the remote moved, and makes the first push of a new branch. With `baseGate.commands` of your own, merges wait while those commands run after such a sync.
- Small tasks no longer wait forever behind the cap of 6 files: the largest package under it is packed, and `ravenseat batch` says ready only when a package can be made, or why not.
- A red precheck no longer shows passing tests as its error lines when a test title holds a word like "failed".
- The reminder offers "as recommended" only when that one answer can apply every item it names, and never for a file grant or a one-way door; after a sync with the remote, merges wait only while the base gate itself runs.
- The stuck check on the back of other commands leaves held tasks alone, and a pulse with slow reads still gets time for its fixes.
- The automatic setup upgrade no longer writes files after a failed or read-only command or from a plugin, task or helper run, and a replaced orchestrator session no longer takes the role back by compacting or by a message
- `add` and `fill` warn again about a named file without an extension (Makefile, Dockerfile), `fill` says a path warning that is new since the add, and the one-line warning keeps which acceptance criteria fail.
- A packed audit, guard, hook or permission task keeps its security review, also in a small pack, and a triage command that only reads no longer takes over the orchestrator role
- Receive and merge no longer call a delivery empty, red or verified when git could not count or the gate gave no verdict, and `wiring --apply` runs your own precheck before it commits
- With push mode per-merge, the background push, push-check and the board now hold on every known red run, also a red full run on an earlier commit with no green full or delta run on top, and on a check record that cannot be read; the reason names the run and which green run clears it. A quick run stopped only by its time budget is not red.
- A first setup is shorter and holds together: fewer steps, a line to start a new session, questions in chat instead of a popup, no plugin paths in the copied `CLAUDE.queue.md`, an empty queue asks what to add, and a plain `ravenseat setup` records its version so later upgrades run by themselves.
- A red precheck also shows a passing line that counts failures or errors ("1 test failed", "failed: 1", "3 errors")
- "push tag v1 and main now?" answered with "push" covers both, the reminder offers no "as recommended" when a reviewer calls the door one-way, and push-check in per-merge mode holds only the own commits the push itself holds.
- A due follow-up is shown also when the plan register cannot be read, waits on a parked task and new counts reach the orchestrator, "Start the queue" inside a started queue skill gives no second hint, `add --warnings` starts no setup upgrade, and a vendored install's skills name the right `CLAUDE.queue.md`.
- You are not asked twice: a short yes ("yes", "as recommended") covers each question just asked once, file grants too, a fix round question goes away when its findings are fixed, and a held step prints the call that passes.
- With push mode per-merge, your "false alarm" answer to a held secret check now counts for the automatic push too, for exactly that commit and those findings, until the session's next push command without that answer, such as the dry run it makes when you take the answer back; the held line names the findings and how to answer.
- The docs now match the product on which safety guards are always on, when a green CI run counts over a red local run, and where to see what waits on you.
- A flaky test file that passes on its rerun counts as green also when vitest prints project names in colour.
- With `review.classK` off, all reviewers come when one that a security path or a review signal asks for cannot run.
- When git cannot count a branch's commits, the queue says so and still warns that work may be lost on release, and `wiring --apply` says to run it again when eslint could not run.
- The precheck shows the line that failed, never half a secret, and guard tests that stood still are reported as stalled, not red.
- The lines a merge prints after a fill show each parked task once.
- A flaky test after a merge that passes on its rerun no longer holds the push, and a review finding tagged for the owner is asked about at delivery also when it is marked mechanical.
- Pictures no longer bring in extra reviewers on a small task: a screenshot with "guard" in its name is no security path, and pictures do not count toward a large batch.

### Changed
- Push-check shows what the secret check found (file, line, rule) before you push, and your one "push" now carries through a held secret check and through agent reports in the chat; a held secret check still passes only on your own answer that it is a false alarm.
- The pages on checks, limits and costs now open with what you can look up: why a task waits, which commit a check ran on, and what you spend yourself.
- The first pages of the docs take you through one task, from adding it to finding it again in a new chat, and the command page starts with what you want to do
- The pages about plugins, hooks, other clients, headless use and work accounts now say what each one needs, what it can send or change, how far it has been tried, how to check it and how to turn it off.
- Parallel work is the stated standard: `set <id> waiting` and `fill --ids` say when free slots are left empty while tasks are ready, and the quota line names a number of tracks only when a cap applies.
- The pages on plans, the project catalog, tasks and full mode open with where an idea, a decision and a task are kept and how to find each one again.
- The technical reference pages open with what they answer and a short map: where work stands when it stops, which board action is which command, and how to add up the event log
- After a plugin update, the first queue command brings the project's setup up to date by itself and says so in one line; a file where your edit conflicts is left unchanged and named.
- A plain yes to one question that names the push (a tag, `batch/` or the base branch), or a clear order such as "update the tag on github", lets that one push through once, without the word "push".
- A new orchestrator session gets the core of the loop from the queue skill itself, and the line after an automatic upgrade says when to run /ravenseat:queue again
- No command asks you to restart the pulse any more: `ravenseat orchestrator pulse` runs the full stuck sweep itself, and the board says the pulse has stopped only when a rescue or away loop you started has stopped.
- With automatic push after each merge, your own commits on the base branch now go out with the next merge that passes its gate on top of them, instead of holding every push until you push by hand.
- Follow-ups, new findings and captured plans are now one count line in the pulse and `show`, printed when a number changes and once after a compaction; "Focus is done" and waits on parked tasks are repeated only on a change too. `show --full` has the full lines.
- Adding tasks gives at most one warning line per task (`add --warnings <id>` prints them in full), `fill` does not repeat them, and a task below its class size goes to the batch queue or needs `own_track` at any value.
- Taking over the queue no longer gives a permission prompt for each status command (`takeover`, `projects`, `mode`, `external`, `resolutions`, `push-check`, `orchestrator pulse`); forms such as `mode full` and `external accept` still ask, and an existing setup gets the rules at the next upgrade.
- On class D and D+ the main reviewer also answers each acceptance criterion MET or NOT MET, and a large packed batch alone brings in only the main reviewer; security paths, audit fixes and risky diffs still bring in the security reviewer.
- Agreed work gets guard code, data files in the code folder and test, lint and type configs without asking you; the security reviewer checks each one.
- A push stops only on something red or unreadable, in every push mode: a full gate that never ran no longer holds it (unless you require a pre-push run), the batch size asks only in push mode threshold, and owner mode still needs your word; `push.ownerAsk`, `push.fullGateAsk` and `push.verdictAsk` are retired and ignored in an old config.
- A MEDIUM architecture or security-design finding the reviewer marked mechanical no longer asks you before a fix round; a tagged or HIGH one still does.
- Reviews cost less: when the main reviewer runs, it answers the acceptance criteria on every class and no gap reviewer starts for them, and reviewers leave out small findings nobody will really meet.
- The main reviewer and the security reviewer read the change first and then only the code around it, and whole files only when something is still unclear.
- Fewer push questions: a missing CI config is only mentioned by push-check, and with push mode per-merge a missing full gate no longer asks; a red check still does.
- `ravenseat takeover` no longer calls a closed session active, `handover show` marks notes whose tasks are done, and push-check names the next free `batch/` branch when the CI proof is missing.

### Hardened
- `ravenseat setup` with `--apply`, `--undo --apply`, `--settings`, `--claude-md`, `--overwrite`, `--update` or `--upgrade`, and `scripts/install.mjs`, are refused when a Codex or Antigravity session runs them (known gaps: `docs/clients.md`), and turning `clients.hostSetup` on asks for your confirmation.
- A plain yes to a push question counts only when the question stands on a line of its own, a yes to a tag starts no other push, and the sample hook jira-sync sends its token only to Jira Cloud.

### Added
- Setup asks once how you push (when you say so, when a batch is ready, or after each merge), with a suggestion from your push history; switching to an automatic mode takes one line from you, and the docs and skills follow the mode you chose.
- A new or resumed session shows one line with what the queue holds and what to say next.
- Small tasks (class K) can be merged on lint and tests alone: set `review.classK` to false, and a delivery whose quick gate ran real tests green gets no reviewer unless it touches something security-sensitive. On D and D+ the main reviewer alone answers the acceptance criteria, so the gap reviewer no longer starts just for them.

## 0.35.0 (2026-12-25)

### Fixed
- A receive that could not take its claim always says so, and the Antigravity guard reads every spelling of a project folder (Git Bash paths, file URLs, links, a drive root)
- Your "push" in the chat still counts after a status question from you, a false alarm from the secret check goes through on your yes in the chat (that commit and those findings only), and a held push names what holds it.
- A short yes no longer answers an older question when the newest one is written as a quote or with a Greek question mark
- A report from before a resume is no longer received again while the new agent works
- A finished task's label on the Timeline no longer runs over the light review part, where it was hard to read
- A push no longer keeps waiting for a chat message that was lost in the input queue, once a later message of yours has come in and the lost one is over 10 minutes old
- The Plan forecast, `ravenseat forecast` and `ravenseat blockers` count archived tasks too, so Plan and Statistics give the same dates; the forecast uses full days only and says which days it is built from
- On the Statistics page the median answer time starts at the question itself and counts only the chosen window, and time with nothing logged and nothing running no longer counts as work or review
- On a phone or in half a window the board no longer slides sideways: Statistics, a chosen chain, long names and the queue lock warning fit the screen, and the selection bar is one row that shows only where cards can be ticked.
- The Timeline and `ravenseat schedule` build their dates, likely range and backtest on the whole 28 days, archived tasks included; the backtest counts tasks that are still open as late; and the board answers while they are counted.
- The cycle, work and review times no longer include time the computer slept while an agent was open, when the board or `ravenseat wait` was running (Windows and macOS)
- The board and `ravenseat cost` leave out the same main sessions that worked in another repo, take every saved task cost at today's prices (or say it is at the price of its day), and never show a cost that was not measured as $0
- A push waits for a message of yours that is still unread, also when an older one of yours has just been read.
- Checks no longer folds a repeated failure away as "Guard built" when its guard stayed green on sabotage.
- `ravenseat blockers` says so when the archive could not be read, instead of only showing lower counts.
- A search in Plan entries shows every match, the In queue fold says when it counts tasks on hold, a hook entry you wrote by hand stays when a plugin update drops its event (not one with `"required": false` that enable has put the plugin's name on), enable starts a paused plugin also when its copy of the queue cannot be written, and queue events send ids and statuses unmasked.
- A packed task counts from its oldest part, so an owner answer given before the packing stays binding, a change made outside the queue is still warned about, and the age bonus is kept.
- The checks workflow from `ravenseat setup --ci` also runs a `gates.quick` row with paths (a workflow you already have is not changed), the "?" on a task's panel names `/ravenseat:ask`, and `ravenseat plugins test` is refused inside a track's worktree.
- A track no longer stands still in a permission dialog on `taskkill` or `Stop-Process` (it is refused at once with what to do instead), and the SILENT line names the tool call that got no answer and how long it has waited.
- A security audit finding that nobody checked again stays listed as not checked again over several runs, and `ravenseat audit report` says PARTIAL when files were left out with `--exclude`, as the board does.
- `ravenseat plugins test` reads a valid answer when a setting such as X_AUTH_ENABLED=true is set, and `ravenseat calibrate` leaves out the time the machine slept.
- Taking a power away from a plugin says so when another power, such as queue or all, still gives it.
- Run now on the board starts a new adversarial review when the agent of the old one died, as the command does.
- Start and fill --ids name the shared file when that is what holds a task while a plugin decides, and doctor weighs your own track limit.
- The board keeps its list of other coding clients when the server cannot read it, and asks again at the next form.
- The Playwright sample with --block stops the merge when the run failed and its report cannot be read.
- An answer such as "alla utom 2" is no longer offered as a ready yes: a word Ravenseat does not know beside the numbers may be an exception.
- A held answer to many questions keeps the text on what to do when your line is a no.
- A track limit you change while a plugin is choosing the number of tracks applies at once.
- A security design or architecture finding you have answered with a ready-made choice or a short plain yes is not asked about again in the next fix round, as long as the finding is unchanged and the hard limit is not reached.
- The notes of your merge checks show in the merge output, `migration-safety` also reads Knex, Rails, Alembic and Django, `bundle-size` measures the task's own build, `bootstrap-codegen` no longer makes Drizzle migrations, and `plugins enable` names a missing key or an older copy.
- The Linear and Jira plugins keep every link when tasks are added at the same time and finish later what failed while the service was down, never with a second issue. The Slack, Discord and ntfy plugins try once more after a short outage, and Slack and Discord both tell you when the queue is idle and when it needs you
- You are no longer asked about a plugin's push power when Claude writes a note that mentions `plugins update`, and a yes with a limit, or one stored by `ravenseat apply`, no longer counts for later fix rounds.
- The pulse names the tasks a launcher started when no new batch runs, a plugin update in the terminal names its new events, and a panel script stops when the board is killed.
- Small guard corrections: no plugin question for a file written after `mkdir`, a large skill passes when the transcript cannot be read, `cmd //c` counts as `cmd /c` in the secret read check, and a chat line that answers one question twice is asked about again.
- Board: your own plugins get the choice to stop the step, and any plugin keeps it when turned off and on; new prices show without a restart; the board is lighter with a large archive.
- In Antigravity the add-to-queue skill now starts with the same note as the other skills: a yes in the chat is no approval.
- The page-shots sample names every link to remove first when two worktrees are left, and cuts an address with a ' in it.
- A plugin that returns the command `board` no longer holds up its own next commands.
- A Claude review answer wakes a session that runs plain `ravenseat wait`, a review from the board that no session ever started ends after 3 hours, a queued message you took back no longer holds a later "push", and the code triage of a pack also checks the pack's own files.
- The docs for the board, the Checks tab and Settings describe the tabs, names and pictures of today's board.
- A merged track's folder stays while a test run in the gate queue still uses it, and the next cleanup after the run removes it; the merge never waits for it.
- When the orchestrator is not Claude Code, `ravenseat wait` now says when each reviewer and triage helper Ravenseat started has ended, done or not, once.
- When the orchestrator is not Claude Code, `ravenseat fill` starts its triage helpers itself, as `ravenseat triage <id> --prompt` does.
- Foundry, an auth token and a company gateway now count as a 5 minute prompt cache, so long waits are cut to fit
- The cleanup after a merge keeps a worktree that a running `ravenseat heavy --now` still uses
- A file under a freeze heading stays frozen when a rule line stands between them, and under a freeze sentence without a colon
- A fix round in a Jest project names a test command that a track may run
- A mission line above a file list, such as "The files are shared, so do not touch them" or "Files not to touch", keeps the files out of the task again, and a line that only says what a script does no longer does
- The pulse no longer suggests a merge for a task you hold back with `pause --merges --task`; its lines give the reason and the command that lifts the hold instead
- A merge or a receive on a queue file from a newer Ravenseat version stops earlier, and `doctor` and `archive --dry-run` say so for a newer archive
- The cut-off merge of a task held back from merge is shown with the hold's reason and no longer wakes the pulse, and the takeover does not suggest merging it.
- The review package lists the briefs a track had at its start, and names apart those that only fit since its files grew.
- A task in a new fix round is called long-running by that round's time, not from its first start
- `--help` as the last word of a queue command, such as `ravenseat plan cleanup --help`, prints the help instead of running the command
- The quick check of this repo now looks at every changed code file, new ones included, and says so when git cannot give the list.
- The Plans room no longer saves while the board says changes are paused, and the board counts agent slots and heavy tasks with the queue's own numbers
- `review-item` closes several findings in one call (all or none), moves a mechanical finding to a task with `--note`, and `--defer-all-L` leaves out a finding another task already holds; finding text is kept up to 500 characters, and `batch pack` no longer brings back a file taken out of a task.
- A review task is no longer parked for a waiting task that could not start anyway, a failing automatic park says so once, and a released test slot is never taken from its new holder
- `run --once --auto-merge` never merges a review task you hold, and prints one HELD line with the reason for each held or parked task
- A fix round taken over with `resume --new-agent` frees its files and its slot when the new agent is gone
- Cut scope and Stop no longer raise a plan's size, continuing after a context limit no longer counts as a fix round, a parked or held rest task takes no new findings, and after a compaction your long messages keep their end and text sent with an image is included.
- A merge keeps added lines that start with `++` when both sides changed the file, and `receive`, `merge` and `undo` stop with a plain message when git fails, instead of going on as if nothing had changed
- A fix round says whether you or the orchestrator spoke and quotes your recorded answer with its mark, a corrected report replaces its own unchanged copy in plans/, and a round that only corrects a report no longer asks you about a guard.
- A plan that grows past its size asks you also when its finished tasks are archived, and a new overrun after an archived answer gets its own question.
- A chat line that only mentions a task, or asks about it, no longer counts as your answer to it, and the plan text a corrected report replaces is kept in the track's folder.
- A message of yours that also holds a loop prompt, or quotes its command, is read before a push, so a stop in it is seen.
- `run --once --auto-merge` prints a HELD line with the reason also for a review task it skips for a partial delivery, an open blocker or an unanswered question; a heavy-run slot is freed also when its holder file is busy during the release; and a failed time log write after an automatic park or continue is said.
- A checkpoint question is counted as waiting on you, and tells you, only once its first part is done, and a change to many plans at once is one save with one undo.
- `tidy --scratch` also removes the old work folders in the temp folder, and the board, `takeover` and the stop hook see a result there before it is copied.
- The settings reference shows the defaults the code uses (`merge.partialStop`, `wiring.stop` and `locks` were out of date), and a test now names a setting whose default differs.
- Combined tasks keep the rules of their parts: a folded part's acceptance criteria give the gap review, and a pack is not auto-accepted when it holds an inspection proposal or a task whose auto-accept you undid.
- Statistics no longer shows the loading bar over figures that are already there, updates the time of figures that could not be refreshed, says so when the archive cannot be read, and its loading text is no longer marked busy for screen readers.
- A long `ravenseat test` from a track waits in short steps instead of being cut off, a mission's Verify line runs the tests through `ravenseat heavy`, and `ravenseat help plan` names `plan cleanup`.
- A message from you that quotes the loop command is no longer taken for the loop's own prompt, and `pick` works again after a worktree folder was deleted by hand.
- A hook that passes its time limit is ended together with everything it started, and on Windows a gate program written as `./name` that cmd cannot start is reported as a gate that cannot start, not as a red gate.
- With the `slack` plugin, one thread that never loads or one question Slack refuses no longer delays your answers in the other threads.
- One Linear issue that always fails no longer holds back the ones after it: they are updated in the same round, and `hooks.log` names the one that fails after 5 tries.
- After a fix round, changes git cannot read give the reviewers the whole diff instead of an empty one; a deferred finding whose rest task was just parked, held or filled stays open with one clear line; a finding a reviewer names as both fixed and doubtful stays open; the owner messages given back after a compaction are only the owner's own, also when Claude Code put a reminder first.
- After a compaction, a scheduled prompt or an agent's hand-back is no longer listed as one of your last messages.
- A track report keeps wiring, known-bug and evidence lines whose code compares a status, and a batch run with a red gate beside a stalled one counts as red and names the red gate.
- `hooks.log` gets every line the Jira and Linear plugins have for you, once each, also when several come at one look or the cause changes while the service is down, and no line quotes an issue's text or a login.
- `--help` after a script such as `ravenseat prepush` or `ravenseat takeover` prints its help and starts nothing, a task handed in with `ravenseat deliver` shows up in `ravenseat deliveries`, a plan is no longer "in queue" or "built" because of an agent check, and a Linear or Jira sync no longer gives a false control file warning.
- The pulse says when a task was handed in with `ravenseat deliver` instead of naming a report that may not exist, and the help for `finding` and `draft-result` each shows its own text.
- The Telegram plugin says to restart the background reader after a new token, and the `ntfy-owner-needed` sample sends nothing and says why when its address has no topic
- On a slow or busy PC the board waits up to 200 seconds for a change to be saved (was 30), and when it stops waiting it says that the change may or may not be saved
- Doctor now warns when a file of the task archive is missing, and a task archived again after the computer's clock was set back keeps its newest version
- The board says that it is still saving when a change takes more than about 5 seconds, and a plugin without events is described in plain words and no longer listed as one of your own hooks.
- A very long line with many comment starts in a changed test file no longer slows down the check for switched-off tests.
- The Discord plugin names why Discord does not answer, the ntfy plugin sends a count when the background reader does not send the question texts, and the setup steps for both say what to do when a message or a new setting does not come through
- "Since you left" shows one CI event per commit with its last verdict and calls only a red one red, the merge figures say when the base gate is off, and "Fixed without you" no longer mixes up tasks with similar ids.
- A JSON file saved by PowerShell (with a byte order mark) is read by every command that takes `--file`, and a file that is missing or broken gives one plain sentence.
- A small finding that its own reviewer lists as fixed by its short name (FIXED: L1 (demo.js:90)) closes by itself in a clean later review, and a refused review-item --map entry prints the single command that works.
- `ravenseat doctor --bundle` counts one look of a plugin as one run however many lines it logged, and a refusal that differs only in a wait time or a process number is logged once
- Two tasks that own the same Python, Rust, Go, Ruby, PHP or Bun lock file no longer run at once, and a fix round names `npx vitest run` only in a project that uses Vitest or Vite, else your `tests.runFiles` command or none.
- `run --once --auto-merge` also waits while a test run uses the task's worktree, a run that names the worktree by a relative path or a link is seen, and a long command that was cut no longer holds the merge of another task
- An automatic merge waits while a test run still uses the task's worktree, so the worktree is no longer removed under the test
- A task that hands in a report gets no files added at `ravenseat add`, a negative token count from Antigravity gives a clear error, and a comment sign in a nested template no longer reads as a commented-out test.
- `run --once` without `--scratchpad` leaves each task in the work folder it already has, instead of moving it to a folder of its own
- The Slack plugin says at once when Slack asks for a long wait, one question that Slack never answers no longer stops the others, signs such as `*` are shown as written, and the plugin guide says how a new token reaches a chat plugin
- A fix round in a project with Jest and no Vitest names `npx jest` as its test command
- When Ravenseat could start none of the reviewers, `receive` and the pulse say so and name the next step, instead of telling you to wait
- A review whose text quotes the commit line of an older review is no longer counted as missing
- `tidy --scratch` keeps a work folder that changed within 7 days, skips a temp work folder that is a link, and removes nothing when `queue.json` cannot be read; a task resumed with another scratchpad keeps its finding references, and `c:\` and `C:\` give the same work folder
- A question that Discord's network blocked for a while, and that Discord then refuses, is named in `hooks.log`, so you know to answer it on the board
- The Slack plugin starts at once with the token of another app instead of waiting out the limit of the old one, and the plugin guide says when `ravenseat plugins test ntfy` sends a count

### Changed
- Test runs of this repo share the machine: a run that starts while others are active uses fewer workers, and never waits.
- The Timeline opens on the finished work of the last 6 hours, with a button for the whole last day
- The Timeline is easier to read, most of all on a phone: tasks that cannot start are grouped by reason with their titles, the table folds by Running, Planned, Cannot start and Finished with a header that stays in view, and the legend and notes are one closed line.
- Settings on the board starts closer to the first setting: the weakened guards are one red line that opens, long lists show five entries and "Show all", and the search finds Hooks by words such as jira, slack or plugin.
- Guards and failures on the Checks tab shows 10 rows of each with a search, failures without a guard first, and each row opens for its log, command and explanation.
- Built on the board is grouped by day with only Today open (a search or filter opens the days it finds cards in), a combined track's card starts with what it contains, and the task panel says each hold, block and question once, without a terminal command.
- Statistics shows every Needs attention warning as a whole sentence, wraps long tile names, and lists the checks that got slower first with the usual ones folded.
- Plans: Inbox titles and summaries can be read in full, the Inbox can be grouped by project, and in a narrow window a plan shows its tasks before a long document, which now opens on its first part with a contents list.
- Decisions in a window narrower than 1200 px shows the list first and one question at a time, with Next and Back to the list; Since last seen is grouped by kind with every event in reach, and the Decided lists show 10 first.
- Plan entries on the board opens on the first project's entries, 10 at a time, without an area row when there is only one area, and the list no longer jumps when the document check answers.
- Chart labels in Statistics are never cut, a cost that was not measured says so instead of $0.00, the printed report shows the 20 tasks with the most guard denials and says how many it left out, Edit opens with its form in view, and Checks has a "?" for each explanation and a ready command per guard kind.
- On the board, work on hold has its own neutral number and is no longer counted in the red Blocked number, "Without project" is a quick filter beside the others, and the search over the cards says "Filter cards".
- A finished track wakes the session once, within seconds of its receive, with the reviewers to start or READY TO MERGE, and something that waits on a question you have been asked is said once and again only when it changes.
- Commands say a repeated line once: reviewer start lines, edit warnings, dead dependencies and the focus list are shorter, `info --json` names what it left out (`--full` prints it), and a large skill that is not Ravenseat's is named once after a compaction.
- Fewer orchestrator turns per review: the reports of one review round arrive together with the last one (a HIGH comes at once), the pulse names a review nobody has acted on, and a track agent continued for a fix round shows as running by itself.
- New installs give subagents a 5-minute prompt cache, which costs less to write than the 1-hour one, and /ravenseat:tune offers the same; a value you have set is kept.
- A numbered answer such as "1,3 as you suggest" to a held merge now gives the orchestrator a ready next step to copy, as a plain short yes does, and a line that says no gives none.
- The update dialog of a plugin names the new events it asks for, and warns when it would get rows of the time log.
- Compaction asks for a shorter summary, and one line a day tells you when the context starts large after a compaction and what fills it; the session log line now says what its size really costs.
- Tracks are told to start at most one slow command per turn, as the last call, so the prompt cache expires less often while they wait.
- The Antigravity package and the Codex instructions now describe the whole queue loop in that client's own tool names, and say that approvals are given on the board or in your own terminal
- A proposal from a plugin is never accepted automatically, also when your rules for automatic acceptance fit it. The same holds for a task it is packed or folded into, and for imported GitHub issues there.
- `linear-sync` 1.2.0 makes no issue for a task the plugin `linear` imported, and a warning shows when both are on.
- The README and the board guide show today's board, with new pictures of Statistics, Plugins and the Timeline.
- You get fewer needless questions: a finding you answered is not asked about again once its own reviewer names it as fixed, "do not name X" is no longer read as a ban on changing X, a question about a guard change lists the protected files your one answer adds, and a stale task the queue made itself closes when its note points at something new on the main branch, and is listed for you.
- A delivery with red gates is no longer listed as waiting on you, since the orchestrator starts its fix round
- `resume --answer` is no longer refused by a file question that is not answered yet; an answered grant whose files are not owned still refuses
- Receive says earlier what would cost a round later: reviewers are told the track's worktree and never to switch branch in the main folder, an automatic receive starts no reviewers when the branch has moved, and a raised ratchet baseline gets a line before the merge.
- The Learn lessons only tell what a feature does, without a question at the end, and in a narrow window each step points at something the screen shows; the demo banner no longer covers the top of the help panel.
- With no `--scratchpad`, mission prompts, review packages and results are kept in the queue data folder, so a reboot or a temp cleanup no longer deletes them.
- `jira-sync` 1.2.0 makes no issue for a task the plugin `jira` imported, and a warning shows when both are on.
- The Jira plugin says more clearly why it could not reach Jira or move an issue, names the status it chose when there were several, waits as long as Jira's rate limit asks, and its setup steps have no gaps.
- Archiving finished tasks is lighter on a big queue: the archive is one file per month, so a write touches only the current month. An older queue-archive.json is split on the first archive step and kept unchanged; an older plugin stops with "update the plugin".
- A plugin with only commands, panels or pages can be turned on without naming an event.
- Codex and Antigravity as the orchestrator are off until they have been tried in a real run (`clients.hostSetup` turns them on, and an undo always works), and six plugins say they are not tried live yet.
- You get fewer needless questions: a track proposes a split instead of asking about it, and the refusal for a file another task owns names the two ways on.

### Hardened
- On Windows, the check that keeps the stored board key from agents reads `/x/...` in a shell line both as drive x and as a folder on the current drive
- On Windows, an Antigravity working folder given without a drive names the same folder through the whole check
- Your chat lines count more exactly: a line typed before a held push never answers it, and a short yes never answers an older question when a newer one was written in quotes or code.
- The Playwright sample asks git for uncommitted changes with the same cleaned environment as the tests.
- The push guard reads a command behind `cmd //c`, the form Git Bash on Windows needs, the same way as behind `cmd /c`.
- What a plugin writes on a task says which plugin wrote it and is never read as your yes to a file, held reviewer reports are marked with a code of their own, and the code review by other models also stops at a short line of a private key.
- The stored board key stays out of an agent's reach also through `ravenseat heavy -- <command>` and `git interpret-trailers`
- An Antigravity session that runs the queue can no longer push, approve as the owner, write the queue's own files or read closed files, and it is reminded once to run `ravenseat takeover`.
- In an Antigravity session, a search that names a queue file and hands it to another program is refused in more spellings, and a read of a queue file passes only by the program's plain name (`grep`, not `grep.exe`, `/usr/bin/grep` or `Git log`).
- A file named under a heading such as "Do not touch" or "Frozen files" stays off limits also when its line only says not to name it.
- On an Antigravity host, more spellings of a line that names a queue state file are recognized, and the broken config can be read by its file address
- On a Codex host, a push is recognised under more tool and argument names, and in a list of several lines
- On an Antigravity host, a search glob that matches a queue state file without spelling its name counts as naming it
- A Codex or Antigravity session that says it is Claude Code is refused as the orchestrator's host; Ravenseat looks at which program started the command. `ravenseat orchestrator programs` lists the programs it sees.
- While a client other than Claude Code is the recorded orchestrator, git refuses a push from the main folder unless it comes from your own terminal; with Claude Code nothing changes, and no hook change needs accepting.
- On a Codex or Antigravity host, a push in the arguments of an unknown tool and a search that finds a queue file by an unusual pattern are recognized in more forms
- A Codex or Antigravity session can no longer give your approval: owner calls, plugin powers and settings that weaken a guard are refused there, and you give them on the board or in your own terminal.
- A Codex or Antigravity session can no longer share the queue files through a check, let agents read a no-read path again, set a key finding aside or write your name in a command's JSON, and after `orchestrator stop` a program nobody can place does not become the Claude Code host or make your calls.
- A devil's advocate answer with an objection line that cannot be read is refused instead of losing that objection, and the check of who last ran the orchestrator also looks in the project's own checkout.
- An Antigravity session can no longer record itself as Claude Code, also when its sandbox hides the process list, and `ravenseat orchestrator programs` says so when it finds no program above it
- `receive` keeps its record of copied plan files in the queue data folder, where a track's file tools cannot change it, and refuses a link in its place.
- `draft-result` run in a track's worktree writes only that track's own result, in its own work folder
- The outside review also finds a private key in a file with an unusual name and in a long key, a plugin's returned commands no longer stop at one that only waits, and the texts a plugin leaves on a parked task or a pause are marked and masked.
- A plugin's returned commands no longer stop at `gates`, `receive`, `merge` or `heavy` with `--wait`, and a task a plugin parks through `edit --json` always carries the plugin's name.
- On an Antigravity host, a line that looks like a push but cannot be read is refused also with `push.unreadAsk` off, and while `queue.config.json` does not parse the read tools open only that file
- On an Antigravity host, more ways to write a search or a package runner flag are recognised when the line names a queue state file
- A chat message that repeats a scheduled prompt as whole lines is never read as your answer, and only a plain `/loop` row is skipped as a loop prompt

### Added
- A hook can be a plugin in its own folder with a title, version, events and the environment names it needs; `ravenseat plugins` lists them and turns them on and off, and `ravenseat hooks --help` now answers.
- A plugin can follow everything Ravenseat logs, one group (`gate.*`) or single events, in batches from a background reader that no command waits for.
- A plugin can add its own commands, run as `ravenseat <plugin> <command>` and listed under Plugins in `ravenseat --help`; a plugin can no longer have the name of a built-in command.
- Plugins can watch changes in the queue: a task that is new, merged, put on hold or released, or gets another status or priority, a question that opens or is answered, review findings and plans.
- Small tasks in the batch queue no longer wait for someone to pack them: the pulse and `fill` pack a group once it is large enough or its oldest task has waited over 24 hours, and `ravenseat undo` takes a pack back.
- Add a plugin from a GitHub link or a folder with `ravenseat plugins add`: you see its commit and the powers it asks for, and answer once. `plugins update` shows the diff first, and `plugins remove` takes it away again.
- `ravenseat plugins new <name> --event <event>` makes a plugin that works as it is, `ravenseat plugins test <name>` runs one plugin with a sample, and the plugin list and `plugins update` name every power a plugin has.
- A plugin you give the power `queue` or `all` can answer, approve, merge and run any other `ravenseat` command, recorded as `hook:<plugin>` and at most 60 a minute.
- A Plugins tab on the board: installed plugins with their powers, a catalog, add from a link after one dialog, make your own, and a guide. `features.plugins` hides it.
- A plugin you pick in `pluginDecides` can choose which tasks start first and how many run at once, the board and the forecast show the same order, and a slow plugin or `capacity.providerCommand` no longer holds up other queue commands.
- Every few commits, or with `ravenseat xreview now`, one or two agents (Claude, Codex) try to prove the new code wrong and you get one joint list to check. Off by default; Codex sends the code to OpenAI.
- Settings on the board shows Codex and Antigravity (installed or not, what each can do, and the setup commands to copy), and a task can be given one of them in Add task and in the Edit form.
- The board can turn the adversarial review on, set how often it runs and who reads the code, show the count at the top, start one now and list the last results under Checks.
- The Checks tab shows the last security audit: how far it came, its open findings, what changed since the run before, and its cost or that the cost was not measured.
- A guide to Ravenseat plugins with the whole catalog, a `playwright-check` plugin that runs your Playwright tests before a merge, and the number of files in the dialog that adds a plugin.
- A plugin you pick in `pluginDecides` can choose a task's model and effort, change its reviewers and start the tracks with its own program; a task left without a full review is shown as not reviewed, a launch that fails puts a running task back to waiting, also from `cloud send` (a fix round stays in review), and no automatic merge (`run --once --auto-merge` or the pulse's) takes a task a launcher started unless `tracks.autoMerge` is on.
- See what waits on you in your other projects on this machine, and since when: **Other projects** in the board's Settings, and `ravenseat projects --others`.
- A plugin can show its own panel (a number, a list, a small table or a simple chart) in Statistics or on top of Flat; you pick the place and the order on the Plugins tab.
- The plugin `page-shots` takes before and after pictures of the pages you name when a task changed UI files. It is off until you turn it on.
- A plugin can have its own page on the board, with a place in the menu that you turn on and move on the Plugins tab. The page reads tasks, focus and figures in a sandboxed frame that never gets the board key.
- Two powers you can give a plugin: `push-override` pushes any branch or tag with no checks, and `push-force` force pushes or deletes a remote branch, with the old commit logged first. `push-force` is never ticked in advance, and Claude can give either one, or `all`, only after your yes in the chat.
- The orchestrator chat no longer loads a large outside skill such as `claude-api`; it asks a helper agent instead, so the skill does not come back after every compaction.
- A chat plugin can bring your answers back. Pair your own chat user with `ravenseat plugins pair <name>`, and answer questions, approve proposed tasks, add proposals, pause and resume from your phone.
- A plugin can look for answers on a timer, also when the queue is quiet, and the board shows when it last looked and if its service answers.
- After a cut-off session, the takeover picture and `pulse-check` name the merge that was cut off with the command that goes on, and the reviewer that has not reported; `receive` on an unchanged commit says who has reported already.
- Answer the queue from Telegram: the plugin `telegram` sends each owner question and proposed task to your private chat, and a tap or a reply is your answer.
- The plugin `linear` turns a Linear issue with a label into a proposed task that you accept, and moves the issue to in progress, done or cancelled with the task. A proposal you turn down leaves its issue as it is.
- An orchestrator that is not Claude Code can have Ravenseat start Claude Code for a task in the background, and `ravenseat wait` says when it is done, or that it is not and why.
- A queue, archive or plan file that a newer Ravenseat wrote is no longer written over by an older one: the command says to update the plugin.
- When another client than Claude Code is the orchestrator, Ravenseat starts the Claude Code reviewers itself, read only, and a reviewer that fails or answers nothing counts as a missing review.
- `ravenseat setup --client codex --apply` now installs the queue's guards, the orchestrator instructions and command rules in your Codex folder, and `--undo` puts your own files back; not tried in a real Codex session yet.
- `ravenseat doctor` warns when your company's managed settings switch off Ravenseat's hooks or its permission rules
- A docs page about work accounts (Team, Enterprise, API key, cloud providers), with what is not tried yet
- Hold one delivered task back from automatic merge while a question about it is open: `ravenseat pause --merges --task <id> --reason "<why>"`; the other tasks merge as before
- A category brief can be chosen by the files a task names, with a `paths` list of globs in its frontmatter beside `applies`.
- `ravenseat doctor` warns when a path in a category brief matches no tracked file; and with two queues in one repo, git's push stop now stays on until neither has another client as its orchestrator.
- `#view=learn` on the board opens a coach card that walks through a lesson step by step, marks what it talks about, and keeps your place, also into the demo board. Two example lessons for now.
- Ask "be critical" or "give me a second opinion" before something is built and get one short look with one recommendation; it runs only when you ask, and a devil's advocate may now answer with one to three objections.
- Four short lessons on the board (your first task, Decisions, questions, review and push), opened from the help, the empty queue or the demo offer.
- `ravenseat instructions` names each `@` import whose file is missing or cannot be read, and the guide says when a project needs more setup.
- The plugin `slack` sends each owner question to Slack and takes your reply in its thread as your answer; it also says when the queue is idle
- The plugin `jira` turns a Jira Cloud issue with a label into a proposed task that you accept, and moves the issue to in progress and done with the task.
- The plugin `discord` sends you each owner question as a direct message and takes your reply to it as your answer, and the plugin `ntfy` can send the question with its choices to your phone when you turn that on
- On a GitHub project `ravenseat setup --ci` also writes a workflow that runs `gates.full` on `batch/` branches, ready for the CI proof before a push (`push.ciProof` stays off until you turn it on).
- `ravenseat doctor` gives one line of advice when a CLAUDE.md or rule file has an `@` import whose file is missing or cannot be read.
- The takeover names a running Codex or Antigravity task whose agent it cannot check as UNKNOWN, instead of saying nothing.

## 0.34.0 (2026-12-22)

### Fixed
- A vendored install now runs the /clear window hook at session end too, and doctor checks the after-compact hook under every event it runs on.
- `ravenseat setup --client antigravity` gives the plain "not under git" message outside a project, keeps the old folder if an undo fails, and maps Read, Write and Edit to the tool names the Antigravity mission uses; a Codex or Antigravity task is launched only when the launcher is on for tracks.
- A Codex or Antigravity task that fill launches now gets its own client's protocol wording instead of Claude's.
- The board works better in a narrow window (Checks rows stack with the action in view, view tabs wrap, count badges no longer cover tab names), Dependencies no longer logs a style error, timeline labels on "waits on you" bars are readable, and "nothing in the focus is ready" shows as one calm warning everywhere.
- The gone-agent warning compares session and agent ids only within one client, so a Codex or Antigravity track is never called gone because of a Claude session; time log rows now name the client that wrote them.
- The Timeline no longer draws a parked task, or one waiting for review with no agent, as running up to now; its ran part ends when the agent stopped, then a light parked or review segment, and the label says "parked since..." with the reason.
- Settings on the board opens in well under a second; today's usage and the model in the last tracks fill in after the rows.
- Statistics Roles and models no longer shows most agents' effort as "unrecorded": an agent without a recorded effort takes the one its agent definition declares, and a mixed-model agent counts under its main model.
- Antigravity guards now block for real (a refusal or guard error answers a deny or terminate with exit 0, as agy 1.6.1 requires), built Antigravity agents load (tools as a YAML list), and tool names and CLI flags match agy 1.6.1.
- The pulse no longer starts a second receive, or asks for one, when a receive by hand finished while the pulse was running.
- The statistics no longer inflate the orchestrator's cost when the status line's total dips, end a block when its task moves on or is done, credit fix rounds to the reviewer that caused them (or say "not measured"), and leave out per-turn warnings of only a few tokens.
- A very long time log (over about 130,000 rows) is read whole on the board instead of coming back empty.
- Settings shows the last usage figures at once, marked "updating", while the statistics rebuild, and never shows another day's amount as used today; missions wrap a heavy tests.runFiles command in `ravenseat heavy`.
- A usage limit pause ends by itself when the orchestrator session's status line later measures the same window below 100 %, so an early quota reset no longer holds the starts.
- The precheck counts `go vet` and `cargo clippy` as lint and names a check whose tool is not installed in its final line, and the Checks tab reads gates written as objects (`{ cmd, paths }`).
- Launched Codex and Antigravity rounds: a refused task is no longer launched on resume, the report is found, a failed run can be resumed, and `ravenseat cost` shows the tokens it used
- A plain yes in chat ("as recommended", in any language) answers a whole round of questions again; question ids with a word after the dot are read, and a held answer names its real cause, with your whole message when only a part of it was quoted.
- The automatic merge waits until every chosen reviewer has reported on the task's current commit, and names the one it waits for.
- The review package says how many functions and new exports its caller and test lists leave out, and a shell read of a temp task output with Select-String, findstr, tac or nl is pointed to the Read tool like grep and tail are.
- A new permission dialog gets its alert again when an earlier one left an end marker behind, an automatic skip is printed once also in a long log, and a guessed root cause of a fix round is logged as inferred.
- Opus 5.6, Sonnet 5.6, Opus 4.1 and Opus 4 usage is priced from the price list (Opus 5.6 was shown too high, Opus 4.1 and 4 too low), and a model version without a price of its own is marked as assumed.
- The automatic batch merge no longer holds up the queue: a batch that hit the time limit is not started again on the same base, the pulse names single merges instead, and `ravenseat merge --batch-stop` ends a running one.
- An "as recommended" answer lands the first time: it reaches a question that shares its id with a delivery notice, adds the files its card says it adds, and round questions close when their task is done or cancelled.
- Merge waits while a receive for the same task is still running, and receive prints its light review decision once, at the end
- A merge reuses the track's green gate run when a check was skipped only for paths the track did not change
- `fill` no longer starts a task that changes a file together with a task that reads it, whichever of the two is picked first.
- A partial merge makes a rest task with only the open points of the newest report and the owner's answers given after it, and none when nothing is open.
- With RAVENSEAT_HOST set to another client, Claude agents keep their track and cost in the time log, and Claude tracks keep the Claude instructions.
- Receive no longer waits minutes for the old version of a slow test file: the regression check has 60 s in all, and the review package names each changed test file it did not run
- With RAVENSEAT_HOST set to codex or antigravity, the board, the review gate and the cost measurement still find and read Claude agents' transcripts, and a Codex agent is never read as Claude.
- A batch merge no longer lands a task that was parked, blocked, set back, given new commits or stopped by its review while its gate ran; the rest is gated once more without it. It also leaves out a task with an open fix round, and waits up to 30 s for a merge lock held for a moment.
- An answer you send while the session works is no longer asked for again when the session compacts right after it.
- The Statistics view recovers by itself after a short file lock, keeps newer figures when an older count ends late, and keeps the keyboard focus on the window button while the tabs load; an owner answer given with a Git Bash path is handed back when nothing was applied.
- Opus 5.6 written with a dot gets its own price, the statistics print without a roles and models card, short times read "under 1 min", receive says when a judgement is older than the newest review, `settings models.<agent>` shows the row, and a Low review with a refused proposal can be recorded again.
- A done command, base gate or regression check that has ended no longer waits up to 30 s past its time limit, and is no longer reported as timed out, when a background process it left behind keeps its output open.
- The board's Hooks panel shows event and variable names again, a fix round with nothing left to fix no longer asks you about the fix-round cap, and text from a track's report is never copied into receive's summary.
- Opening Settings no longer holds up the rest of the board while it counts what tidy would remove; the printed line for an Antigravity hand run names the tools a read-only subagent has
- A clean worktree that still has a task's branch checked out no longer stops the task's next start: `prepare-track`, `set <id> waiting` and `release` free it and name it; one with changes, and the main checkout, is left alone with its path.
- `ravenseat wiring --apply` goes on putting the other files back when one cannot be restored after a failure, and names that file.
- The shell check no longer asks about an `=` inside a temp path or an npm scope such as `@org/pkg`.
- A class U track's plan files are written to its scratchpad folder and copied to the main tree's `plans/` at receive, so they are no longer lost with the worktree.
- A HIGH finding in a reviewer's report file now stops the merge also when the same reviewer has a clean report from an agent, and the stop for an unbound report names the right remedy for each kind.
- Undo of an Antigravity install refuses when an installed file was edited in place, a review key with a longer name before it no longer closes another finding, a report that says "Nothing left." makes no rest task, and a wrong RAVENSEAT_HOST is named as the reason no task starts.
- Small faults around merges, settings and undo: receive names each WIRE line that `wiring --apply` would refuse, a merge waits for a receive that has just started, the batch line says when gates are reused, doctor and the board show a set effort as set, and undoing an Antigravity install leaves no second copy in the plugins folder
- The automatic batch leaves out a task whose receive still runs, a batch gates with only its own tasks' gate set, and two batch processes no longer lose each other's records.
- Reading an environment variable or a file with a static `.NET` getter in PowerShell no longer asks for approval as a write; `ravenseat doctor` says when a client is installed but this session's PATH is older than the install
- The read guard no longer trims a file with binary content, and it judges a link by the file it leads to, so a link to CLAUDE.md is denied like CLAUDE.md itself.
- A HIGH from one review client is no longer lost or closed when another client's report of the same reviewer uses the same code or is clean; also, automatic QA is offered and run only with a command set, a plain silent pulse stays one line, a report from before a restart is not taken as new, and the base gate runs `{ cmd, paths }` rows
- The warning about a done command that checks nothing now reads `&&` chains around a pipe correctly and no longer appears when `pipefail` is set.
- An automatic batch merge no longer stops when its lock file is busy for a moment; it goes on while the lock is still its own, and the log names the error code.
- A queue agent that removes a temporary file and then reads a queue file on the same line is no longer refused.
- Undoing an Antigravity install on another drive leaves the installed folder whole when a file in it is locked, and the undo can be run again.
- `ravenseat release` leaves the task's worktree alone while an agent may still work there, and a long line of repeated launchers no longer slows the owner-first check
- `merge` no longer goes ahead beside a receive of the same task that started at that very moment.
- Merge and pick say how a read-only task (class U) ends: its report is received and the task is set done, with nothing to merge.
- A launched Codex or Antigravity track now shows its own session id, start and end in the time log, and the output of agy 1.6.1 is read
- Merge waits when a running receive's claim cannot be read, an open model or effort list on the board no longer closes when the card is updated, and a half-done Antigravity undo says which files to copy back.
- `ravenseat cost` counts the turns a forked orchestrator session copied from its source once, not twice.
- `ravenseat takeover` no longer calls a quiet track without a report delivered; it shows a live run of the track as WORKING.
- With the board key off, the Plans tab loads in a new browser tab; a few smaller faults in the guards and the hand run are fixed too
- A line with many repeated git options, dotted ids or comments no longer makes a hook or a gate hang.
- `review-item --round <n> --commit <sha>` and `--commit` close a finding about a missing test only with a commit that is newer than the review and still has the test; a finding that stays open says why and what to do next.
- The automatic batch merge tries again after a failed plan (at most three times for the same tasks) or a busy merge lock, and no longer forgets which batches it already tried.
- A short owner answer in any language ("Ja", "Oui") works at the first try with a reading that quotes it, a quote that differs only in case or punctuation passes, a hold gives the reading to copy, and status lines after a question no longer hide it from the answer.
- A launched Codex or Antigravity run that reports an error, such as a reconnect, and then finishes is now read as finished with its result and token use. A run that ends on the error still counts as failed.
- Undo of a merge whose last steps still run now says to wait for them, a merge stopped by a raised baseline names the flag that carries your yes, and undo of the Antigravity setup refuses a backup copy that changed since the install.
- The alert for a waiting dialog is no longer cancelled by other messages in the session, the pulse no longer asks for a fix round that is already running or delivered, and an old test that only times out is reported as not run instead of as a changed test.
- A receive that is running keeps its claim when the disk refuses to read it (a second receive tries for about a second, then names the file in one NOTE), Decisions shows the card that gets the focus when a row is answered elsewhere, and a question about another fix round goes away once you allowed the round with a file grant.
- A high finding in a report that belongs to no review of the task no longer holds up a merge (it is named and stays open as a medium one), one from an earlier review still does when its reviewer ends after the fix round started, a gate run left behind by a restart no longer counts as running, and a link to a guard file is reviewed like the file itself.
- A reviewer report that does not parse cleanly now holds back an automatic merge or defer even when the same reviewer reported later from another client.
- The automatic batch says so when a start could not be taken back, instead of promising that the next pulse tries again.
- A batch merge no longer reports "no verdict" when a gate was red before the test suite stopped itself on an overloaded machine; it is red and names that gate.
- A usage limit pause that a newer reading has lifted no longer comes back with the next limit, Undo of a model choice on the statistics page survives a refresh, a thinking share of 0 % is no longer shown as not recorded, a model setting for an agent that does not exist is refused, and a script that a registered guard runs is never granted to a task automatically.
- Statistics no longer warns about the 1h cache after a switch to 5m, calls a check busy without calm runs to compare, counts a push twice in the CI pass rate, or shows a cost trend from under 5 merged tasks.

### Added
- Host-neutral RAVENSEAT_PROJECT_DIR and RAVENSEAT_PLUGIN_ROOT are read before CLAUDE_PROJECT_DIR and CLAUDE_PLUGIN_ROOT, with the same checks; gate commands never get RAVENSEAT_PROJECT_DIR.
- A launched Codex or Antigravity track's event output is read at receive: a refused tool (soft denial) or a failed run marks the delivery PARTIAL with its own line, token use is kept on the attempt, and a launched process that died without a report shows as gone.
- `ravenseat setup --client codex` lists the Ravenseat hook entries it would add to your Codex hook file and writes nothing; `--apply` merges them in, keeping your own entries and a backup that `--undo <id> --apply` restores, and refuses until Codex has a policy host the hook bridge can load (hook format unverified until a real Codex run).
- Statistics shows a 'Cost per merged task per day' chart right after Cost per day; a day with cost and no merge is marked 'no merge'.
- Antigravity writing workers get their own sandboxed agy process per worktree, with a per-track settings file that keeps them out of the main checkout and other tracks; a hand run must confirm it before use.
- Statistics shows the thinking share of output in its own card, a bar per role with a suggested cap line, "over cap" marks and Try it actions; one loading bar sits under the window buttons, and the class labels K, D, D+ and U explain themselves on hover.
- A new task owns the test file of its source files from the start, and a track gets test files that import its own files without asking; migrations, auth and RLS files with their tests, and guard tests are never granted automatically, and no test is while a registered guard command does not name its test files by exact path.
- Print report on the Statistics tab opens the browser's print dialog with every section for the chosen window, ready for paper or PDF.
- `ravenseat finding lows` lists every deferred Low finding with no recorded outcome, by file and scored, and `ravenseat finding outcome` records what became of one, with evidence.
- Choose the model and effort per task class with `ravenseat settings set models.byClass.<class>` and `models.effortByClass.<class>`; `none` goes back to the default, and a model name Claude Code does not take gives a warning.
- Deferred Low findings get a regular review: when enough new ones have piled up, the pulse has one read-only agent check the top files against today's code, and at most 3 fix tasks are proposed for your yes (`ravenseat finding lows --brief` and `--record`).
- Receive and draft-result name every acceptance criterion and bonus line a track left unanswered, a MET that cites a file the branch did not change, and a fix round that changed none of its finding files (warnings only)
- A Models card in the board's Settings with three choices (Standard, Save tokens, Highest quality), a model and effort per task type under Adjust, a preview before it is saved and one Undo.
- When the machine slept, the queue says so in one line with the start, end and length, that time no longer counts as a stuck run or a silent track, and `ravenseat fill` warns once per session on a laptop that will fall asleep on battery.
- The gate gives no verdict (exit 3, never green or red) when a test wrapper stops itself on an overloaded machine, so the run can be repeated without a search for a culprit; a second such stop in a row on the same code is red.
- Board.key setting: the board keeps its key across restarts by default, so open tabs keep working; agents can neither read nor write the stored key; session gives a new key on every start, off turns the key off (doctor warns).
- The CONTROL FILES CHANGED warning at receive shows which lines changed in `queue.config.json`, `.claude/settings.local.json` and `CLAUDE.local.md` since the track started; a file that holds a secret is never copied or shown.
- The Statistics tab shows cost by number of fix rounds with the top causes, how build agents start, cost per task in each class, effort compared inside a class only, thinking in USD, files added to running tasks, and the top guard rules first.
- Choose the model and effort for one task, with `--model` and `--effort` on `ravenseat add` and `edit` or in the board's Edit form; the open card says what a waiting task will run with and where it comes from.
- The test weakening warning at receive also names a JS or TS test that was commented out in a file that keeps other tests. It is a warning only.
- On a wide window the board shows four overview numbers, a Decisions list by day with filter tabs, progress bars and a late mark on Flat cards, and a Timeline with Today, status rows and week and month ranges.
- A task can say what it hands in with `delivery` (`code`, `report` or `code-and-report`), so a review or an investigation of any class is received as a report without a commit or a merge.
- Antigravity can now follow the same write and push rules as Claude in a queue project: ravenseat setup --client antigravity --apply installs the hooks instead of refusing, and other projects are left alone.
- A message you send while the session is working can get a short receipt from code when it comes in, a check mark and the time (`ownerQuestions.ack` set to `receipt`, off by default).
- Push-check and the pulse print one PROOF NOTE when more than 100 unpushed commits have had no green full run or CI proof. It is only a note and never blocks, asks or pushes.
- The setting push.proofNoteCommits (100, 0 = off) sets when push-check and the pulse show the proof note, and the note offers a CI proof only when push.ciProof is set up
- Fill can launch ready Codex and Antigravity tasks (read-only, class U) in the background with clients.<id>.autoLaunch, while Claude tasks keep their agent line; a failed launch puts the task back to waiting.

### Changed
- The minutes in `show`, `next`, `fill`, `start` and `info` are the measured time for the task's class and size in the last 7 days (28 days when the week has too few), instead of the plain estimate; the queue order is unchanged.
- Board Settings shows each setting with its name, control and one short line, the rest of the help behind its "?" button, and the rows appear at once while the tidy count fills in after.
- Cost lines in `info`, the measurement line and the cost report's not-measured note now show the tokens a launched Codex or Antigravity run recorded; dollars stay "not measured" until a price source is chosen.
- Quota and usage-limit readings are per host: an orchestrator host without a quota reader (Codex, Antigravity) shows "not measured" instead of Claude's numbers, and the capacity provider is told the running host.
- `ravenseat wait` and `ravenseat rescue` give the running host's own wakeup and schedule advice, so a Codex or Antigravity host no longer gets Claude Code's /loop and CronCreate lines.
- The Dependencies tab gives the graph more room: the longest chain and the counts fit on one line beside the toolbar, a queue lock is one line with a Show list, and the Display and Legend buttons centre their text.
- The Statistics card "Guard decisions" shows 10 tracks a page with Previous and Next instead of one long list.
- Statistics shows Needs attention as one row of short chips (full text in a tooltip, the rest behind "+N more"), the five key figures as one compact line each with their details in a tooltip, and the sub-tabs stay at the top while the page scrolls.
- The Timeline draws its bars at once (about 1 s cold instead of 8 to 11 s) and fills in the likely range and the backtest after; parts that load show a moving loading bar, the same one in Timeline and Settings.
- The Statistics figures build about three times faster on a long queue (any window, 28 days included), with the same numbers as before.
- Settings rows have tooltips (Night window explains its format and what happens inside it), choice lists use the full row width, switches keep their pill shape, and the weakened-guards banner folds to one line; Checks tabs explain themselves, levels are coloured pills, categories have their own colour, and status pills never break mid-word.
- Board tidier: Decisions lists earlier answers in a closed, searchable section instead of the "not entered in the decision log" line, confident project proposals are accepted by themselves (undoable), Dependencies arrowheads show in front of the next node, and the top bar drops the "Work queue" heading text.
- A review report with harmless format slips (a stray dash, commas or spaces in the counts) is read, one without all three severity counts never counts, and the merge stop says what is wrong with it.
- `ravenseat merge` applies and closes a wiring item that only swaps or drops a path in `.ravenseat/guards.json` to a file the same merge deleted or renamed, and says so in its output; every other guard change still waits for the owner.
- Tracks and reviewers use fewer tokens: they no longer narrate between tool calls and write prose only in the final report.
- The board fetches only what changed since its last poll, "Since you left" answers at once when nothing is new, and a Statistics tab that cannot be fetched says so in its own panel
- When a protected file, a guard change or a stopped merge needs you, the refusal now gives one ready question to answer in chat and the command that runs after your yes; you are never asked to type a command.
- The Quality and autonomy tab answers a question per card (does the work land right, how much runs without you, where does it stop on you), shows why tasks missed and the figures per class, and says which question categories can run without you; security, legal, database and delete questions are always kept manual.
- Statistics, Quality and autonomy shows where faults were caught and which reviewers pay off as charts, and the checks table has time per catch and a verdict; the check load moved to Machine and health.
- `pulse-check` and `show` start fewer git processes: the checks for tracks without an agent, silent and spinning tracks share one worktree list and one last commit per branch, and ask again as soon as git changes.
- Other merges and queue commands wait less for a merge: the merge lock is released before new tracks are started and old branches are cleaned up, and the time log is read before the queue lock.
- The queue's two largest logs grow more slowly: a closed review item is archived once instead of twice, and a session row repeats its usage figures only when they are new. Costs, usage and undo are unchanged.
- `ravenseat gates` in wait mode starts one node process less, so each gate run uses a little less memory.
- A batch merge is as fast as single merges: it reuses the tasks' green quick gates, or runs one quick gate for those that share files, and never the full suite for ordinary tasks. The full gate before a push stays.
- `merge --batch` lets other merges go on while it cleans up, finds the cause of a red linter with the linter alone, and tests a base left unverified by reused gates in the next batch.
- The Cloud tab says in one line what it is for, with the rest behind a "?", and the warning for a done command that checks nothing sees more masked forms (grouping, `sh -c`, `| sed`, `| grep -v`).
- `ravenseat edit` names the test files that import an owned source file and are not owned, as `add` does.
- `ravenseat wiring <task> --apply` runs the project's eslint on the files it changed before it commits; a line that breaks lint is taken back and named with its W id.
- An open Settings asks for new statistics less often while they keep updating (at most once a minute), and not at all while the tab is hidden.
- The board's start line says when a stored board key was deleted because the key setting is session or off, and stopping a gate run also ends a process its command left behind (macOS and Linux).
- `ravenseat pick` for a Codex or Antigravity task makes the worktree and the mission itself and prints only the step you do in that client; `ravenseat doctor` prints the full command for your own terminal
- Gate runs start faster on Windows, and two runs side by side no longer wait for each other's writer check; a merge of one task runs its quick gate again when the recorded result came in while another run was open.
- `ravenseat merge --batch` makes about a third fewer git calls, so it finishes faster, most on Windows.
- A merge and its gate runs ask git fewer times, so a merge finishes sooner.
- Queue agents are stopped less often for reads: one small text file in the data folder can be read from the shell, `ravenseat stats prompts` and `ravenseat <command> --help` pass, and on Windows a PowerShell pipeline that only reads and filters is no longer held as a write.
- Fewer questions about fix rounds. A failure with an unknown cause gets its next fix round by itself, up to the hard limit (`errorRoute.hardCap`, default 8), and a security design finding asks you the design choice itself instead of whether to run another round.
- Far fewer questions about files. Agreed work gets nearly every file it needs, logged and listed at receive, and a guard or hook it gets is checked by the security reviewer. Secrets, settings, CI, migrations, package config, the push guard and the grant rules still ask, one yes from you covers the fix round it is for, and a rest task with only low findings starts approved unless it needs one of those files.
- A `ravenseat heavy` run with many failed tests prints the first failures in full (up to 16 KB) and the rest by name, with the full log path; the error list stops at 30 lines and says how many more there are.
- A new review-rest task waits for your approval as a proposal, a commit made after the review that adds or changes a test closes a finding about the tests, a green delta review of the recorded commit and round closes the findings it names as fixed, whichever reviewer raised them (a report written as a file: only its own reviewer type), and a test or test helper is granted automatically only when its delivered text can be read and names no auth or row level security code.
- The temp files of a finished gate run (`ravenseat-gate-queue-<user>/runs`) are removed after a day instead of a week.
- In a track, a long ravenseat heavy run is waited for in slices under 3 minutes with a RUNNING line and a Next command, so the agent keeps its prompt cache and never ends its turn on a test run.

### Hardened
- With another client recorded as the host, the cost and activity readers and the default mission text follow that host and read nothing in Claude's format, while the guard hooks keep reading their own Claude payload.
- The secret read guard also sees a secret file printed through echo, printf, Write-Output or a heredoc, and each quoted pattern in a Grep glob; a lost track is not resumed while the merge lock cannot be read.
- `ravenseat add` drops the fields only the queue sets (such as `blocks`, `started`, `triage`, `bonus`, `remarks` and `merge_waiting_on`) and names them, and an owner answer from before a task was added no longer shows as its mission override.
- The precheck counts a guard test run only when its exit code cannot be hidden by the rest of the line.
- The branch delete after a merge keeps a branch named in `productionBranch` or `excludeBranches`, as tidy does.
- The board deletes its stored key when board.key is session or off, refuses a write without Origin when there is no key, and guards the key file through share paths and hard links too; a failed statistics build no longer shows local folder paths.
- `ravenseat merge` swaps a deleted path in `.ravenseat/guards.json` by itself only for a file the same merge added or changed; any other swap stays an open wiring item with the reason.
- Your last message keeps its age after a compaction, so the same age rules hold, and a scheduled prompt that comes in mid-turn never counts as your answer or your "push".
- An Antigravity tool call from a worktree, or from a project your workspace does not name, is refused with one line when its folders belong to two queue projects (your own session with two projects open works as before), and a queue agent's read of a file: URL is checked in its decoded form.
- On Windows a file name with a trailing dot, a trailing space or a stream suffix is also read as the file Windows opens when it sits behind a link with such a name.
- The security reviewer is told about a file granted without you also when a track removed the path alias that shows it reaches auth code, and when the task was packed into a batch.
- On Windows every write check reads a file name with a trailing dot, a trailing space or a stream suffix as the file Windows opens, and on Linux and macOS a picked task's run folder in the temp folder is used only when it is your own and closed to others.
- A TypeScript guard script that the guard registry runs by its built `.js` name is asked about too, never granted automatically.

## 0.33.0 (2026-12-18)

### Changed
- The guards no longer open permission dialogs by default; a step that needs your yes is refused with one line naming the question, and the orchestrator asks you in chat and waits (approvals.dialog on brings the dialogs back).
- In push mode owner, push-check and the held-commits line no longer print a push command or suggest a push; the CI-proof steps appear only after you say "push".
- Settings has four tabs (Run & Cost, Quality & Safety, Git & Push, Board & Interface) with read-only rows in one closed Diagnostics & config file fold and no links to hidden settings; Checks says in one line what it is, shows one tab row with status dots and five status words; Cloud has a heading, Refresh and clickable task ids.
- Fewer stops on owner calls: add --by owner and decide --apply-recommended with a literal --ids list no longer ask, a protected-file grant on your chat line runs without a dialog (approvals.protectedGrantDialog off by default), an old owner line runs with a note (approvals.ownerLine log by default), settings set writes a weakened guard with one warning line, and resolve --choice 1 on a question with no choices records its recommendation.
- Owner answers and stop words are read in English only; a yes in another language goes through the orchestrator's stated reading, any newer owner message ends reuse of an older short yes, and the owner-first note asks the model to read a stop or wait in any language.
- Merge now stops only for the safety floor (.claude/, CLAUDE.md, git hooks,.github/workflows/,.npmrc and other agents' instruction files) and warns for other protected paths; protected paths no longer block parallel starts or raise a task to the D+ gate, a missing review report or open medium and low review items warn instead of stopping, and done no longer waits for wiring items (each old stop has a setting to bring it back).
- Calmer defaults: the fix-round plateau question is off (the fix-round cap stays), a git hooks or config difference warns instead of stopping receive, merge and push-check (gitSurface warn), and a guard hook that itself fails lets the call through in a vendored install (guards.onHookFailure allow; forced pushes, branch deletes and --mirror stay denied)
- Queue merge commits carry a `Queue-Task: <id>` trailer, and push counting, undo, bisect and conflict context also find a task from it (a squash merge with one parent included).
- The board shows fewer rows above the columns: focus and Next up share one status line (a small Set focus pill when no focus is set), the duplicate next-step row is gone, the view tabs hide on Decisions and Checks, one Clear all empties search, filters and toggles, a Search / Go to (Ctrl+K) button opens the command palette, and selected cards use the bottom bar on every screen with the preview starting by itself.
- Every board page has a "?" with a short plain-English explanation, Statistics links open only settings the gear shows (by their names), and shorthand like S, T1, P50/P85 and the bare class letters is written out.
- Decisions shows every choice of a question as its own button with the question first; Since you left and Sort start folded, the catalog sits behind a link, Seen on a stuck card is kept after a reload, and away mode shows its approved lines with Apply approved.
- The orchestrator chat reads well in a terminal, the desktop app and on a phone: no tables, quiet routine steps, numbered owner questions with a recommendation and a reply hint, and the answer itself counts as the receipt.
- Focus starts with "How focus works" closed, each step has up, down and remove buttons, tasks in an open step open the side panel, and Dependencies folds its legend and options, adds zoom buttons, shows a question in place and warns once when the queue is locked by a dependency cycle.
- /ravenseat:tune, /ravenseat:kickstart and /ravenseat:add-helper now run only when you type them, so they no longer add to every session's start context.
- The cleanup sweep now trims old queue logs: finished leftovers in runs/ after 24 hours, changelog archive months after 90 days or past 20 MB (never the newest), and gate logs after 3 days instead of 7.
- The free-text handover note is retired; after compaction the handover comes from handover.json and queue.json only, and `handover now|write|archive` print one line that points to `handover rule|note|show`.
- Plans is calmer: no legal or Before prod parts while those modules are off, owner questions link to Decisions, one Add to queue button per plan, the extra tools sit under Tools, and 1 to 4 no longer change a priority by surprise.
- Board cards are calmer (one status signal, size only when heavy, no buttons on the card), and the task panel shows status, blockers and 2-3 main actions first, with More for the rest, Approve on proposals, and the mission and technical details folded.
- Track agents start leaner (no PowerShell, ToolSearch, REPL or Poll tool), triage starts without CLAUDE.md, and the security reviewer loads its web checkpoints only for web, URL, HTML, path or parsing diffs.
- With autonomy safe or full, a track that ends with a DONE report is received as soon as it stops, not at the next pulse.
- `add` now hints at mirror files and direct test importers a task does not own, warns when a K task looks too large, and only warns (no longer refuses) an orchestrator guard task without a "must never" criterion; `edit` of a mission or bonus prints the same warnings.
- The Plans room's Filter menu says Preset views and Clear all, as the Tasks room does, and the board help describes the bottom selection bar.
- `ravenseat audit init` leaves style sheets, images, fonts,.md,.lock and.map files out of the audit units and takes a repeatable `--exclude <glob>`; run.json lists what was left out, so one large style sheet no longer makes parts oversized or the token estimate useless.
- Statistics opens on one 7d, 14d or 28d window for the whole page, a Needs attention strip that shows only when something needs you, and five top tiles whose figures no longer repeat lower down.
- An owner call the guard cannot confirm on the owner's chat line now says first what is missing (the id, a --reading, a fresh line, or to run it alone), and review-item may share a line with an owner answer
- Statistics shows four sub-tabs below the tiles (Cost and tokens, Flow and speed, Quality and autonomy, Machine and health) with closed folds for the detail, plain words and no figure twice.
- Agents that read a lockfile, log,.jsonl or queue file whole, or any file over the read stop limit, now get the first 400 lines (the last 400 for logs) with a note and outline instead of a denial, saving a round trip.
- The Statistics cost per day chart says in one line when tasks from a client that reports no token use are left out, and shows the orchestrator part in its own colour.
- The board's Statistics view draws its header, tabs and placeholders at once and fills each tab as its figures arrive; after a queue change it shows the last figures at once, marked "Updating", while fresh ones are built in the background.
- The board stays responsive while Statistics are rebuilt (the build runs in the background), and a daily budget no longer makes each board refresh wait for the figures.
- Receive now ends with a short SUMMARY block of its key lines; a fix round's brief lists every open review item and refuses a round with nothing to fix; a test commit closes a reviewer-tests finding; review-item --map takes --note to move a before-merge LOW to a task.
- `ravenseat pick` and `resume` print a readable hand-run instruction for Antigravity tasks instead of raw JSON, and `add`/`edit` warn when an Antigravity task is writing work, since it runs read-only until its hooks are verified.

### Fixed
- Statistics no longer advises switching to the 5 min cache because of the main session's reads, the fix rate says too few from finished tasks instead of agents, and a window where every CI run timed out shows a "none judged" row instead of no row.
- review-item --commit no longer closes a finding only because the commit changed its file; the commit message names the key, or --fixed-elsewhere says why, and a --reject refusal names every missing part at once.
- The board's Push: line now says BLOCKED for a red CI, a missing pre-push run or an open merge hold, with push-check's reason and next command; Auto-accept off and Night run save at once; review, hold and block cards get their buttons; closing the panel clears the chain dimming.
- PowerShell's short write aliases (ri, sc, mi and the rest) count as a write only where a command starts, so a script variable with the same name no longer refuses a read of a queue file.
- The guards no longer refuse harmless commands that only mention a guarded name: a grep pattern, a commit message or a test name filter, an escaped `\$(`, a redirect into the scratchpad, `rm "$TMP/x"`, `tar -tzf` and `sc query`; a real write to the guarded file is still refused.
- The owner-first hold no longer counts an API error as an answer or older model text as the reply to a message that arrived mid-turn, and it also holds `ravenseat queue <step>`.
- `ravenseat cost` now reads a transcript over 300 MiB from the start of the time window instead of skipping it, so the orchestrator's long main session counts in Turns and tools, Waste and `--polls`, with one line naming each file read in part and the bytes read.
- A fix round the pulse prepares for a merge conflict past the fix-round cap now starts, instead of resume asking the owner and the pulse logging AUTO REENTRY failed.
- Receive gates, auto-batch merges and the stuck sweep no longer open empty console windows on Windows.
- Background runs on Windows no longer open console windows from their child processes: every detached start passes the hidden-window setting on, and the last unhidden calls hide their window.
- An owner call that reuses an owner line already spent on a protected grant no longer opens a permission dialog; it is refused with the next step to take (one batched `decide --apply-recommended` for question answers, a new owner line for a file grant).
- `merge --allow-guard` and `--allow-unreviewed` with the owner's fresh chat line in --owner-said now run without a permission dialog, once per line; a missing or used line is refused with a pointer to ask the owner in chat.
- Doctor's unused MCP server and plugin line now reads whole recent sessions (head and tail of very long ones) and judges by main sessions, so servers in use are no longer called unused.
- The clear window after a push now also starts for `git -C <path> push`, the /clear offer is shown to you as a visible line, and the fresh session after /clear is the orchestrator at once with its own resume text.
- `merge --batch` now runs your before.merge hooks for each task and leaves out a task they stop, and a hook that crashes or blocks no longer approves, grants, answers or pushes anything.
- `ravenseat add` no longer opens a console window on Windows while it looks up callers for its hints.
- The board's Add task form marks the field an error is about, so a screen reader names the field with the error.
- The precheck's node safety check no longer skips added lines after one that starts with "++", nor every line when git's diff.mnemonicPrefix is set; GitHub release notes and issue comments also count squash-merged tasks.
- With merge.strategy squash, tidy and the merge's cleanup now remove a squash-merged task's worktree and branch instead of keeping them as "not merged".
- Util.promisify(exec) gives { stdout, stderr } again under the hidden-window default; a solo merge with merge.strategy squash lands;.ravenseat/ hooks and guards.json are protected control files; heavy refuses a % in a Windows word; node value options no longer hide a queue call; decide --apply-recommended over a file-grant question needs the owner line or reading to name its ids and files, as resolve does.
- A track's compaction no longer counts as an orchestrator session compaction in the time log, so the compaction rate shows the real one.
- The automatic receive after a track finishes now runs in the main checkout, so it no longer does nothing when the hook starts in a track worktree; a failed start is logged instead of lost.
- The board shows a gate that starts, moves or ends on its next refresh instead of up to 10 minutes later, and never reads the machine queue in demo mode; `doctor --bundle` masks a secret inside a list (such as `apiKeys: [...]`).
- The automatic base sync no longer moves main during a batch merge (it skips quietly and tries again), checks the git hooks and config before it fetches, and never opens a credential window on Windows; a manual sync waits for a running batch.
- The Statistics cards Blockers and Guard decisions now count and title over the chosen page window instead of a fixed 7 days.
- `--help` or `-h` on an owner command (resolve, question, approve, qa, proposals, resolutions) now prints its usage and changes nothing, and a `resolve` with neither `--answer` nor `--choice` is refused instead of closing the question with no answer.
- A before.merge hook now sees both the old and the new path of a renamed file in task.files, so a rule on a protected path also catches a file moved out of it.
- After the owner-line spend record was lost or reset, new owner lines were refused as already used; they now pass once again, the record's lock waits long enough on Windows and never writes without it, and a call refused on one answer no longer uses up the others.
- An owner answer in chat now also answers the queue question registered right after it when the answer, or the question it replies to, names that question or its task, so the owner is not asked twice.
- The 200 MB session log advice after a compaction now shows to you; the review package lists project briefs; a brief link outside the briefs folder is never read; track restores keep `$` paths and stay under the context limit; cancel keeps a branch a detached worktree still holds.
- A branch that only deletes a guard file now runs the guard tests in the precheck, a resumed squash merge records the squash commit, the merge retry trusts a squash commit only under the squash strategy, full gate runs no longer count skipped path rows, and sync checks the checkout again under the merge lock.
- Background git calls for cloud tracks no longer open a Git Credential Manager login window, and the board's Setup panel shows a migration setting changed after the board started.
- Your yes to a file-grant question ("Grant <file> to <task>?") now adds the file to the task in the same resolve or decide --apply-recommended call, even when the question was asked without --action; a grant answer that would leave the file unowned is refused instead of being closed.
- An imported GitHub issue stops showing as new at once, the board's issues row refreshes after a background fetch, and the poll file is read as data only.
- Statistics: a 7d/14d/28d pick while the figures refresh now lands on the chosen window, the red error line goes once fetching works again, night dialog waits follow the window, a few check runs show as too few with their counts, and window and tab choices work with blocked browser storage.
- The Board's Statistics tab loads again; its focus line helper clashed with a name in another board script and stopped the whole script.
- A bulk decide that applies nothing (the list changed, or every picked item was refused) no longer uses up the owner's chat line; the same line can answer once more.
- The auto-approve-rules sample finds a config in.ravenseat/ or QUEUE_CONFIG and never approves the merge guard's extra hook configs; the hooks board shows every event of a multi-event sample and no longer draws into another panel after a fast toggle; jira-sync and linear-sync write their link file atomically.
- A review finding that failed to parse can be closed as fixed (--commit with --fixed-elsewhere, or --done), and batch pack leaves out a task that holds deferred findings from a task still open.
- Owner flag words inside a quoted value (such as a task's JSON mission text) no longer stop the line as an owner call; a real owner flag still asks.
- A commit message or script with backticks or $( ) inside single quotes, or a PowerShell if ($var) { block, no longer asks for approval in the main session.
- `qa.auto` (offer, auto or off) is now a listed setting with its default, so the settings command and the config schema know it.
- A PowerShell line that sets a variable to a constant (`$id=$null`) or prints a foreach loop variable in its block no longer asks the owner; a call through a variable still asks.

### Added
- queue.config.json has a JSON Schema, so VS Code, Cursor and JetBrains autocomplete and check it; setup adds "$schema" to a new config (or with --settings when it is missing) and never replaces one you set.
- worktree.copyFiles copies listed gitignored local files (an .env.test) into each new agent worktree, only ignored and untracked files inside the repo, no symlinks, at most 1 MB, contents never printed; a setup step such as prisma generate goes in the worktree.created hook.
- Receive warns with one line when a change touches a large, often-changed file, suggesting a split.
- In GitHub Actions a red gate prints ::error lines with file and line for vitest, jest, tsc and eslint failures, so they show inline on the PR and the commit; the pulse keeps the base branch current by itself when the remote moved and nothing is unpushed (a fast-forward only, at most one fetch per 10 minutes), and otherwise says once that ravenseat sync brings the commits in (also ravenseat sync --auto).
- Statistics shows health signals: a Needs attention line when tokens per turn jump over 2x (with the Claude Code version), the CI pass rate after push, check load against a calm machine with the top flaky files, slow guard runs, track and main-session compactions apart, and the cost with no task by reason.
- A read-only Safety options page on the board lists every guard setting, also the hidden ones, with what it guards, its value now, its default and the command that changes it; Settings links to it.
- `ravenseat setup --upgrade` brings settings, permissions and project copies up to date in one idempotent run and stops in a session still on the old version; the status line no longer names a plugin version, `ravenseat update` prints the two exact steps, and the setup skill asks one question.
- Push.mode per-merge (opt-in, "Automatically after each merge"): the rules for pushing the base after each merge, with the weaken warning in Settings and an extra line when the base branch is the production branch.
- Opt-in squash merges (merge.strategy squash: one commit per task for repos that require a linear history) and conventional commit subjects (git.commitStyle conventional, accepted by commitlint's default rules); the defaults are unchanged.
- User hooks: your own programs run after a merge, after a push, when the queue needs you and when it goes idle, with versioned JSON on stdin (`ravenseat hooks`, `ravenseat hooks test <event>`, a doctor row per hook).
- `ravenseat diff <id>` shows what a task changed (its branch, or its merge commit once merged), `status --bar` prints one short line for a shell or editor status bar, and lite `add --mission -` takes the mission from stdin.
- Kickstart proposes gates from Makefile, justfile and Taskfile targets (test, check, lint), a pnpm-lock.yaml repo is run with pnpm, and `heavy --now` starts targeted pytest, go test, cargo test, jest and dotnet test runs at once.
- User hooks for before.merge (may stop a merge, with a required flag), worktree.created (setup in a new track worktree) and task.added (a quoted note on the task, for you only).
- User hooks can approve, grant free files, answer owner questions or ask for a push when their own "may" list says so; every such change is recorded as hook:<name>, never as you, and a push still passes the push guard.
- Doctor and settings advise name enabled MCP servers and plugins that recent sessions never used, with their rough token cost in the start context.
- `ravenseat hooks enable <sample>` copies a readable sample hook (diff-hygiene, migration-safety, bootstrap-codegen) into.ravenseat/hooks/ and wires it in queue.config.json; `hooks disable` unwires it and keeps the file.
- After a push with a session log over 150 MB and an empty queue, the push output offers /clear; the fresh session resumes with the same queue state and handover notes as after a compaction.
- The board has an Add task button beside the search, file paths in the detail panel can open in VS Code, Cursor or Zed (board.editor, off by default), and in WSL, containers, Codespaces and SSH the board prints its link instead of trying to start a browser.
- A gate row can be `{ "cmd":..., "paths": [...] }`, so in a monorepo the quick gate runs it only when the change touches those paths (full gate and push proof still run every row), and the ntfy and Slack sample hooks ping you when questions wait or the queue is idle.
- `ravenseat since --brief`, a short phone-friendly morning brief (work, cost, machine, stops with their cause, what waits on you, suggestions with their commands), shown once by itself on your first message after 4 hours away.
- Push mode per-merge now pushes the base branch in the background right after each merge; merges and the queue never wait on it, and push-check and the pulse show a failed or paused push.
- `ravenseat doctor --bundle` writes one redacted diagnostics file (versions, doctor rows, the config with keys, e-mails and home paths masked, task counts, recent run durations, hook latencies, no task text) to attach to a GitHub issue yourself.
- Code missions get a "Failure paths" section with a test per line, checked when a task is added, and K, D and D+ track prompts end with a short checklist of the most common review findings.
- Away loops can stop on a count or a spend: `pulse-check --until <time> --max-merged <n>` or `--max-spend <usd>` drains the queue once that many tasks are merged or that much is spent since the loop started.
- `ravenseat setup --preset solo|team|unattended [--dry]` fills existing settings for your project's shape in one answer, shows each key's old and new value, and skips a value that weakens a guard unless the owner confirms it.
- `ravenseat resume --root-cause <key>[,<key>]` records why a fix round was needed (mirror-file, caller-wiring, test-gap and more), and `ravenseat stats rounds` counts fix rounds per root cause.
- The board's Setup section names your own hooks that may approve a merge, with their event and powers.
- With git.commitStyle set to conventional, track missions name the commit subject form (type(area): summary), so a commitlint hook no longer refuses a track's own commits.
- A board card shows the gate that runs or waits for its task now ("quick gate · 1m 40s", "waits for a quick gate slot").
- The board now shows version drift, duplicate hooks and large old scratch or idle agent worktrees when there are any.
- An opt-in timer (issues.poll, off by default, every 15 minutes to once a day, on the board's settings page) fetches the repo's open GitHub issues into a local file and says "You have N new issues on GitHub" next to Waiting on you; `ravenseat issues review`, `dismiss` and `later` go through them.
- Track missions list where things are in the task's large owned files (top-level declarations with line numbers, at most 50 lines), so agents reach their first edit with fewer search calls; `mission.outline: false` turns it off.
- With the GitHub issues timer on, the return brief and the board's Decisions room show the new issues, and the board can import, dismiss or keep them for later.
- The orchestrator pulse and the after-compact brief advise a restart with continue, once a day, when the session log passes 200 MB (setting sessionLog.warnMb, 0 turns it off).
- Missions get short category briefs from docs/queue/briefs/, chosen from the task's fields (at most 3 briefs and 600 tokens); the review package lists which ones the track got.
- A Hooks page on the board (linked from Settings) lists the sample hooks and your own, switches a sample on or off, shows whether its env variables are set and its last run.
- Statistics, Cost and tokens: a Roles and models card shows runs, cost and fix rate per agent role, model or effort, and the tokens card says whether the 1h cache pays off, with the thinking share of output in its "?".
- Statistics, Quality and autonomy: Automatic steps shows per step how many runs completed, failed or were done by hand first, and Agreement with recommendations shows per question category how often you followed the recommendation and your median answer time.
- `ravenseat add` and `edit` warn when a done command checks nothing (`true`, `echo ok`) or fails without saying why (`grep -q`, `test`, `cmp -s`), with a form that prints the reason; Statistics shows fix rounds per task by brief set, and this repo ships G, V and S briefs.
- /ravenseat:tune offers to keep Claude Code transcripts for 365 days and give subagents a 1-hour prompt cache (each once, skip by default), and advises heavy gate slots from the free memory, CPU load and gate times measured now.
- Two team hook samples, linear-sync and jira-sync: `ravenseat hooks enable` keeps one Linear or Jira issue per task, moved to done on merge and commented on push, with credentials read only from the environment.
- The orchestrator marker records which client hosts the queue (`ravenseat orchestrator pulse --host <client>`, `RAVENSEAT_HOST` overrides it); a client that cannot host is refused.
- Receive takes an investigation's (class U) report with no commits as its delivery, without --force: no gate runs, and it ends with set done instead of a merge; a missing, old, RESULT-less or unfinished report each gets its own line.
- Automatic QA checks are offered by default (`qa.auto`: offer, auto or off); a red or timed-out check leaves the entry for manual QA with the reason and is never rerun unless you pass `--again` or the task is merged again, and each run ends with one line of what was approved and what is left.
- `ravenseat setup --client antigravity` builds an Antigravity plugin package from Ravenseat's skills and agents (with PORT-NOTES for what could not be ported), lists what an install would write, and installs only with `--apply`, keeping a backup that `--undo <id> --apply` restores (format unverified until a real Antigravity run).

### Hardened
- The state-file guard skips a search only when every flag is a known read-only one, and a commit message with an apostrophe or a Windows path passes again
- A change to a custom helper's agent file the task does not own stops the merge again, in the solo merge and the batch alike.
- A merge override on the owner's chat line now needs a reading that names the task and quotes the owner's own words; a reading on an unrelated line is refused.
- With gitSurface "warn", a git hook or git config written during a gate or track run now stops push-check, receive and merge until you remove or accept it, and a hand-set command in queue.config.json is logged as a hash, never its text. The read guard now stops a read when it fails, even with guards.onHookFailure "allow"; the push and write guards still follow the setting.
- When another program holds the queue file open on Windows, the error and doctor now name that program, a stopped write waits longer before giving up, and agents are steered from raw reads of the data folder to ravenseat info.
- A merge stops when queue.json or the custom helper list cannot be read, and the merge preview checks custom helper agent files too.
- `add` refuses an orchestrator-written task with no checkable acceptance, an unowned test file, a new file outside new_files or a guard without a "never" criterion, each with a one-line fix, and names unowned callers of a changed export as an `--add-files` hint.
- One owner chat line answers each question it was the answer to once, through resolve or decide alike, never a question asked after it; decide's list words (all, 1-5) now count for file grant questions, with no new dialog.
- Cancelling a task or running tidy keeps a branch outside the queue prefix, a protected branch or a branch another open task uses, with one line saying so; edit hints now check owned paths against the base branch.
- A deleted, cut or changed record of used owner lines or used "push" words no longer lets an old one pass again; owner lines said after the loss keep working at once.
- Push mode per-merge sends only commits the queue merged (any other commit holds the push with one line: push by hand), and checks the git hooks and config before it fetches or pushes.
- Owner lines and "push" words used before the spent log existed stay used when their old marker file is deleted later.
- After a push, only the session that holds the orchestrator role resumes the queue on /clear; a /clear in a second session shows who holds the role and how to take it over, and changes nothing.
- The approval guards see a queue call behind an unknown node option with more flags after it, ask before a shell line writes or removes the spent owner record's witness file, read `\printf` and PowerShell's escaped cmdlet names as the commands they are, and no longer treat `.ravenseat/data/` as a control folder.
- The board's Hooks panel shows your own hooks' commands redacted, with URLs cut to their host, and its console line names only known samples.
- An owner chat line no longer passes a decide whose question ids the guard cannot read (an "explain" after an id, a digest-bound --apply file, a list word with no list), excluded ids are no longer answered or spent, and older owner lines keep their time.
- The background push (push mode per-merge) holds a push whose commits carry a queue data file or a private path, as merge and the push hook do, and merge reuses a receive gate run that skipped a path-scoped row the task did not touch.
- The write guard now keeps queue agents off the issues poll file and the imported issue bodies in the data folder; a project's own issues/ folder stays free.
- The push guard now refuses a queue agent's shell write to every protected state file and folder in the data folder, including the issues/ folder, as the file tools already did; the list comes from the store register, so a new protected file is covered at once.
- `set <id> done` now runs the same review gate as merge, a green delta review in a file closes items only with its review binding, and an unreadable host never lets a Claude reviewer answer in a file.
- The shell write guards read past a lead word's options (env -i, sudo -u, timeout 5), short shell flag forms (bash -ce, pwsh -com, pwsh -encoded), PowerShell's write aliases and cd /d.
- An owner flag that only one shell reading sees is held when the tool is not known, and the owner record guard reads bash's $'...' quotes, PowerShell's curly quotes, a $( body's end and a # comment the way the shells do.

## 0.32.0 (2026-12-17)

### Changed
- The queue changelog archive stores list changes as the added and removed items and splits into one file per month (changelog-archive-YYYY-MM.jsonl), so it grows far slower; no row is ever deleted.
- Approving a file grant for a parked task now prepares its next round in the same answer and the pulse names its start; a declined grant keeps the task parked with the reason.
- A track's matching test file and its own changelog fragment are granted by rule and logged with the reason (follow-on-test, own-changelog); another task's fragment and a protected ratchet baseline now go to the owner.
- Intake triage gives a young task a ready verdict from code, with no triage agent, when none of its owned files changed on the base branch since it was added (`triage.skipMaxAgeHours`, default 48).
- The owner-first refusal now names the owner message that waits (its time and first 80 characters, secrets redacted) and says to answer it in text before rerunning the step.
- The archive pass also moves old resolved owner questions and their logged answers out of queue.json, so every command reads a smaller file; `resolutions`, `ask` and the board's task history still find them.
- A depends_on on a parked task now adds the task with one warning line naming `ravenseat continue`, and a ratchet baseline is granted to the task that owns its guard, with the merge stopping a raised count for the owner.
- Fill reads queue.json a few times instead of about twenty, and its hint lines read only the recent end of the time log (about 0.4 s faster per fill on a large queue).
- The handover after a compaction is a short block (at most 1,500 characters) with the owner's rules and notes from handover.json, its age, a warning when it is older than the last merge or owner decision, and the last round read from the queue; `ravenseat handover rule|note|drop|show|migrate` edit it.
- The owner's prompt hook skips the decide-list build while the queue is unchanged and reads queue.json once, so each owner message starts faster.
- A short owner yes ("yes", "as recommended", "yes to both", "as recommended on 2 questions") now approves the ids the orchestrator's last question named and stays usable for 30 minutes; protected-file grants, bulk decides and pushes still ask (`approvals.assent`, loose by default; rigid restores the old reading).
- The push guard answers a plain git status, diff or log about twice as fast; it asks git for the branch only when a rule needs it, with the same decision for every command.
- Start --force and resume --force now go past a read overlap (another task changes a file this one only reads, or the other way round) and print one line naming it; an owned-file clash still stops them.
- A waiting owner message no longer stops routine queue steps (receive, merge, fill, pulse-check, track starts); they run with a note to answer first, while approve, resolve, add, cancel, settings and push still wait, and a stop or wait word holds everything.
- Every owner action now has a chat path: surface, owner-log, unlock and helpers accept pass on your chat line, away and dontAsk refusals name the chat path first, protected grants and a digest-bound decide --apply pass on a line that names the task, and a message starting with "!" is read as your own command line.
- The orchestrator's wind-down (about 350k context) now gives a note on next, start and fill instead of stopping new starts with exit 6; only the hard context stop refuses.
- Owner messages no longer hold queue steps: only a push waits, a stop word or an unmatched owner line gives a note, an owner call without --owner-said runs on the owner's newest line, and an owner line over 30 minutes old is refused. An owner call that shares a line with another queue call keeps the dialog unless that call is on a short safe list (resolve, approve, decide, fill, next, show, pulse-check, info, receive, read-only lookups), and surface, owner-log, helpers and unlock --force pass only on an owner line that names them.
- Only the newest red clean-gate copy stays on disk, until the next clean run removes it, and batch merge gate logs go under gate-logs/ (loose ones move there at the next batch merge).
- Owner answers in plain words ("yes to both", "1-5,7", "as recommended", "ja, kjør") pass owner calls without copying ids: the orchestrator states its reading with --reading, which the change log keeps next to the owner's line; dotted ids such as AUD-B3-5.fixcap3 and an owner line sent together with an agent report are read too.
- The queue pulse no longer copies the whole queue for its auto-unblock check when no task is in review or parked.
- The gate's test pick no longer runs the merge and receive tests for a change to its own rules, nor tests that only list temp folders (code inside strings, fixture parts, helper parameters handed a temp folder), which cuts the costliest wrong picks.
- In push mode owner, your newest chat line with "push" now counts as the push approval, so the push no longer asks again; it also covers the CI fix re-pushes until CI is green, and the model, not a word list, judges whether you meant push now (`push.chatWord`, on by default).
- Push-check now prints the CI proof push as one ready command to the next free batch/<date>-<n> branch, with the CI watch to run after it; it still never pushes.

### Added
- The advanced setting `approvals.protectedGrantDialog` (on by default) lets a protected-file grant pass on your quoted chat yes when off, and the dialog it keeps when on now names that setting.
- Under autonomy safe or full, the pulse merges one clean ready-to-merge task by itself (green proof on its tip, no open review or wiring item, no merge hold) instead of waking you to type the merge; `ravenseat autonomy` counts these merges.
- Under autonomy safe or full, the pulse prepares the fix round of a task back from a park with a conflict (budget left, a free slot, no hard conflict) and wakes the session once with a START REENTRY FIX line; a prepared round no agent takes goes back to waiting after its reservation time.
- `ravenseat tidy --scratch` lists the scratch folders of tasks done or cancelled over 7 days ago with sizes and removes them with `--apply`; `ravenseat tidy --idle-agents` does the same for clean agent worktrees idle for 48 h.
- `ravenseat sweep` lists dependency locks and stuck slots (dead or circular dependencies, read-only holds, running tasks with no agent, unreceived deliveries, one question holding many tasks), each with its fix; the pulse runs it now and then.

### Fixed
- `resolve --by owner --owner-said "..."` keeps the owner's line on the answer, and an unquoted word that is no question id is refused with the flag it belonged to.
- Granting a plain file to a task after its plan review no longer makes fill ask for the review again; a protected file, a database grant or a file in a sensitive zone still asks.
- `ravenseat xreview pack --scratchpad <dir> <id>` reads the task id, no longer the folder, when the flag comes first.
- `catalog propose --from-answer` finds an owner answer that the archive pass moved to queue-archive.json.
- The track start map now reads long missions stored as files, checks every moved reference, shows tests for scripts and default-only modules, and finds multi-line export lists and `.js` imports of TypeScript files.
- Track agents may run `ravenseat test <id> <files>` as their instructions say, and `draft-result` keeps the threat model, self-review and red-first sections in track-result.md
- Receive no longer warns CLAUDE SETUP CHANGED when the Claude app syncs its own skills into ~/.claude/skills/synced/; your own skills are still watched.
- An owner call held back by OWNER FIRST no longer uses up the owner's chat line, so the retry passes without a repeat ask; `plan prioritize-many --set-by owner` passes on the owner's line like the other plan calls.
- Pulse-check no longer says JAMMED for a task parked in review, a live fix round or reviewers still at work, and a FINDINGS line with `L3` counts three LOW findings.
- `add` refuses a path marked "(new)" in backticks, as "(new file)" or in short form when the file already exists, naming the existing path, and a taken id now comes with the next free id of the same prefix.
- A gate that fails on different test files in two runs of the same commit, each passing alone, now counts as load: no fix round and no stuck-track question; a deferred wide gate still runs the cheap register checks at receive.
- A merge whose fast-forward fails after green gates is finished by `merge --resume` with no second gate run, and the PARTIAL merge stop leads with the resume that needs no owner dialog.
- The board's settings can now change the extra limits (such as maxReview and reviewTakesSlot) instead of answering "unknown setting", and an idle board no longer rebuilds its view and plan register every minute.
- Cancelling a task that has folded parts now puts the parts back in the queue, as setting it cancelled does; order-only queue changes keep their detail in the changelog archive, and the changelog archive moves to its month file after a missed rotation.
- A queue lock no longer stays behind when Windows holds its file for a moment at release, and state files saved with a byte order mark (Notepad, PowerShell) read everywhere.
- A reused pid no longer holds a gate lane or keeps leftover gate folders, a busy holder file no longer ends a gate run, and a stopped run is no longer marked stopped while alive nor wakes the session; a waiter whose lock was taken over now ends instead of waking twice.
- Review findings with a wrong severity field are read from their code, a closed shared finding clears the merge stop, and "0" or "none" no longer counts as an owner question.
- Receive's gate run now keeps running when receive itself is stopped (a timeout or a closed session), a second receive on the same commit follows it instead of running the gates twice, a track's own queued gate run gives its place to the receive of that track, and the stuck sweep no longer starts a receive beside a live merge of the same task.
- Away nights no longer open a dialog for a timed-out push guard check or an AskUserQuestion, a busy away.json keeps its last value, and a nightly `--until 08:00` loop runs again on night 2.
- The pulse names an open continue round instead of calling the task idle, an abandoned new round frees its review slot after the configured reservation time, a re-entry conflict clears once fixed after an auto park, and parks left on done or cancelled tasks no longer cost a queue copy every pulse.
- The track end check now covers fix rounds, counts only an end line at a line start, and the track context guard skips API error rows and reads a short transcript tail first.
- A review finding shared by two reviewers keeps the highest severity, and a green delta review closes it only when every reviewer that raised it agrees; the delta package now lists open findings instead of "no findings".
- Merge --resume now lands a tested merge commit that carries the folded changelog and says why when the checkout is on another branch; pre-gate hooks get the real commit range.
- Receive now opens the owner question of a track that ended with no commits even after the pulse listed its report, always uses an explicit --result, never deletes a receive claim it cannot read yet, and keeps the last review package when it stops with "Nothing changed".
- A task whose agent died no longer keeps a slot after `set waiting|done|cancelled`, fix tasks respect the free-disk floor, `fill --ids A,A` starts A once, and `resume --new-agent` after an unreachable continue no longer asks a false plateau question.
- The pulse no longer reports a failed silent resume as fixed, catches a first start whose branch was never made, treats a track holding the evidence lock as waiting for the gate, and never prints GONE and FIXED for one task.
- An owner grant of a protected file no longer asks a second time in a dialog when the owner's chat line, quoted in --owner-said, names the task id and every granted file.
- `ravenseat merge` now stops on a flag it does not know instead of merging anyway, and `merge <id> --dry` prints what the merge would do without merging.
- `wiring <task> <item> --done "<what>"` closes a wiring item made outside git (an untracked file, a dashboard); `inspection snooze` keeps the owner's file grant to the proposal and gives it to the next one; `resume --answer` refuses while a file grant for the task is not in its owned files yet, and names the grant command.
- The queue rules and skills now only show steps the hooks accept: owner questions in chat, owner calls with `--owner-said`, no `$(...)` commands, `pulse-check --agent`, and `tidy --worktree` for cleanup.
- A chat "push" whose use cannot be recorded now goes on with one printed line instead of opening a push dialog.
- After a move from the vendored install to the plugin, `setup --settings` removes the old local hook entries so each hook runs once; update guidance names the scope active here and adds `claude plugin update... --scope local` after `pin-local --refresh`; a vendored upgrade now writes raised guard timeouts and widened matchers; `setup --record` refreshes a stale status line.
- `ravenseat doctor` checks done tasks in at most three git processes instead of two or three per task, names pnpm, yarn or bun in the node_modules fix, says nothing about.gitignore where there is no git, and reads settings files saved with a byte order mark; the guard for an unreadable config also catches `git -C "<path with spaces>" push`.
- The cleanup sweep keeps temp files an open store journal needs, tidy no longer half-deletes a worktree when Windows holds a file, worktrees with only a node_modules/.vite cache and Claude Code agent-locked worktrees are cleared, and old clean-gate copies are swept.
- Settings prune removes only settings that repeat their default (an active time limit, the data folder and private paths stay), and permission switches saved for you in queue.json now show and count as weakened guards.
- Reviewer FINDING lines in bold, numbered or quoted form are now read, the reviewer prompt shows a filled example and the count rule, and FINDINGS counts that differ from cleanly parsed lines are a notice instead of stopping auto-defer.
- `ravenseat mode`, `kickstart gates --apply`, doctor and the permission sync read config, settings and queue files saved with a byte order mark (Notepad, PowerShell); `kickstart gates --apply` keeps the file's line endings and writes atomically, and `doctor --fix` leaves `.gitignore` alone while queue.config.json does not parse.
- Owner answers pass more often: free-text flag values (--remark, --status, --mode) never need naming in the owner's line, a file grant that granted nothing keeps the task parked, a decide note no longer replaces the recommended answer, and operational answers are logged.
- Statistics now count owner interventions and reopens from the archived changelog, show the orchestrator's own cost per day and the 5-hour quota window, and leave tasks from clients that report no usage out of the cost figures.
- A tests-only change under a vitest projects config gets the delta proof instead of a full run, a track with a migration file gets the D+ gate, intake triage reads every path a proposal touches from its proposer's start, and a sessionTimer-style file no longer calls the security reviewer.
- The base check fills `{base}` in gate commands (no false red), its flaky rerun keeps the targeted base, a pre-push run of another command no longer counts, a change to a one-letter root file makes the tree dirty, and the CI watch never takes an older green batch run over a newer failed one.
- `setup --root .ravenseat --ci` writes a CI workflow that reads `.ravenseat/queue.config.json`; `ravenseat queue doctor` runs on a broken config, `ravenseat queue <cmd> --help` shows help, and the format canary keeps camelCase keys apart.
- `ravenseat edit <id> --files a b c` (and `--add-files`) takes every path given with spaces, not only the first.
- A review FINDING line with any mark word in the severity column keeps that mark and its severity from the code; a project's own migrations folder now raises a track's gates to D+; a test config with an include outside test or projects blocks needs a full proof.
- A chat "push" no longer asks about the task count or gets spent by a refused push or an older CI green; `ravenseat push-check`, `cancel --by owner`, `decide --apply-recommended --ids`, project Makefiles and single-quoted `$` lines no longer open stray dialogs.

### Hardened
- Add and edit refuse a dependency on a parked task (or a chain to one) unless --reason says why, the fill diagnosis names such waits as blockers, and park lists the tasks that now wait on it.
- Tasks that own guard files get the threat model and security self-check in their mission, add warns when such a task has no "must never" criterion, and their targeted pick includes the red-team tests that import the changed guard.
- Queue agents can no longer write the owner mark key, the test quarantine list, the secret scan ignores or the gate budget history with the file tools, and every state file in the data folder now states who may write it.
- Queue agents can no longer run an orchestrator script (such as make-mission) through a renamed copy, and a change that adds an allow or auto-grant rule now gets a security review.
- The gate runner never ends a reused process id on Windows, a stalled or cut-off rerun never counts as green, evidence reads during compaction keep the newest run, and a run leaves no empty lock or beat files behind.
- A GitHub post with `--by owner` or `--i-understand` still asks, `edit --add-files a b` checks every listed file, and a track can no longer add an env, key or secrets file to its task.
- `edit --json` from a track worktree can no longer set the owner stamp, fix-round record, review items, wiring, blockers or park state, and a `--json` value that is not an object is refused with a clear line.
- The push guard now reads a git, deploy or migration command written with capital letters (GIT, Vercel, Supabase) as the same command, and a main session started with --agent gets the usual base push questions.
- Merge --batch sends a task that raises a ratchet baseline to a solo merge, takes over a batch lock held by a reused pid, releases its run lock on exit, and retries a fast-forward blocked by a busy index.
- `merge` reads its flags once, so a flag hidden as another flag's value no longer gets past the merge hold, and `merge --batch --dry` is refused instead of merging; `review-item --batch` and `--defer-all-L` now expand a bare file name in a finding to its full repo path, or leave it out of the task's files, so one loose path no longer blocks the other findings.
- A receive that was killed before it wrote its claim no longer turns off the one-receive-at-a-time check for that task; the empty claim is taken over after 30 seconds.
- The automatic merge of one task checks the autonomy setting and its merge guards again when the run starts, so a review item, wiring item or hold that came after the pulse keeps it from merging.
- An owner chat line now covers each task only under the command word that names it ("approve T-1, park T-2" no longer passes park T-1), and an automatic receive lifts reviewer or merge lines only for the head it ran on.

## 0.31.0 (2026-12-16)

**Nothing that waits without an agent holds the queue any more: the pulse parks idle review tasks to free slots, takes back files whose holder is done, and a parked task comes back up to date with the base. One proof per push (a green CI run is enough), a merge-only hold while a push is tested, a plain "yes" answers the question before it, one park engine that checks who holds a file before a park ends, and fewer settings.**

### Changed
- One proof per push: with push.ciProof on, a green CI run on the exact tip counts even after a red local full run, the pre-push run no longer asks for a second proof, push-check names one cheapest next step, a large batch stays at the standard level, a red full run whose only extra errors are vitest worker timeouts still gets its file rerun, and CI skips the heavy jobs on main for a commit already green on its batch/ branch.
- Pulse-check names a held task that blocks waiting work, with the unhold command, and a task back from a park with a merge conflict and no agent, with the fix round to start; each once per state.
- `wait --pulse` takes over from a plain waiter, and ALREADY WAITING names the waiter's mode and the next step.
- Long output from test runners other than vitest and node:test (pytest, cargo, go, tsc, builds) is now cut to its error lines with context, head and tail, and a pointer to the full log; lockfile changes in the review package's per-file diffs show as one line.
- Three more settings are fixed and retired (metrics.idleGapMin 5, queue.missionInlineMax 16000, awayLoop.maxHours 10); a leftover key changes nothing and doctor names it in one INFO line.
- Settings cut B2 (round 1): mission.riskFirst, plans.postCheck, plans.tolerance, shape.nudge, the decisionSignals thresholds and six planChecks switches are no longer settings; their defaults always apply, and doctor names a leftover key in one INFO line.
- The install line adds the marketplace by its raw marketplace.json URL, so only the plugin folder is fetched (about 13 MB instead of 63 MB), and doctor's update hint still names the newer version after such an add.
- `ravenseat decide` groups a list of more than six items under theme headings with a table (Nr, Id, What, Recommendation), says a shared recommendation once, shows an owner question's optional why_now after the recommendation, and ends a bulk answer with Applied and Still open lines (`decide --full` keeps the cards).
- The context map at track start finds index imports and tests by file name, says why a file was not read (missing, large, unreadable), never guesses a test command, marks a search cut by the time limit, and runs git history only for fix rounds; time log rows record effort, compaction window and cache TTL when known, so `cost --split effort` has data.
- `ravenseat merge --batch` now takes a task whose open wiring items are all exact text (after, before or replace), makes them in its merge commit before the gate and closes them; receive names each WIRE line that is not exact text, and a guard change is never applied by the batch.
- Two tasks that own the same ordinary file now both start by default, with a SOFT LOCK note; migrations, protected paths, hotspots and the locks.hard list still block, and "locks": { "mode": "hard" } brings back the old block.
- Owner questions go in the chat instead of a popup by default (ownerQuestions.popup), and the queue-step hold while your message waits for an answer can be turned off with ownerFirst.enabled; each deny names the next step and the setting that changes it.
- Pulse-check no longer asks you to receive a track whose receive is already running (one RECEIVING line, exit 0), and the board and pulse show the quota percent as measured or estimated with the 5-hour window.
- `ravenseat cost` now says how many orchestrator transcripts its Waste figures leave out, and the polling report lists the top agents beside the top tracks.
- The live cost notice for running tracks is retired, with its two settings and its doctor row; `ravenseat cost` shows the same costly tasks, and a config that still sets the keys keeps working.
- A review task with no agent that blocks waiting work is parked by the queue whatever it waits on (merge, a red gate, a fix-round cap, the rest of a partial, receive or the owner), and `merge`, `resume` and `continue` take it back with no hand step; under soft locks they go ahead next to another task's file with a SOFT LOCK line.
- 18 more scope, catalog and intake settings are retired and always on at their defaults (the reuse, new folder and dependency notes, the catalog doctor row, plan links, excerpt, stack facts and dependency rows, not-building matches, the mission's tools block and the triage rule numbers); a config that still sets one gets one doctor INFO line.
- In soft lock mode, two tasks that own the same program source file in a protected code folder (such as scripts/orchestrator/) now run at once with a SOFT LOCK note; instruction, hook and config files stay hard locks, and locks.hard can still make a source file hard.
- A long gates, receive or merge call that is still running now exits 0 with the RUNNING line (QUEUE_WAIT_EXIT75=1 keeps exit 75), a merge that landed with open wiring prints MERGED first and exits 19, and a guessed command such as runs, stop or hold names the real command or choices.
- A `gates` call without one mode and a `handover write` without --from now name the right form in one line, and the exit code list reads in number order.
- One engine parks, continues and ends auto parks: auto-unblock runs first each pulse and the autonomy hold step only resumes an idle merged partial, so two park paths can no longer disagree; every auto-unblock edit writes an auto-transition audit event.
- `run --once` no longer runs a pulse-check step whose output nobody read; its automatic receive, fix and batch steps and its RUN notices stay with the orchestrator's pulse.
- With push.ciProof on, the main session's plain push to a batch/ branch asks no push-branch question; a forced push or a delete of it is judged as before.
- `ravenseat tidy` and the pulse name a cut-off or running batch merge with the step it stopped in and `merge --batch --resume`.

### Fixed
- A short owner "yes" ("ja", "ok", "som anbefalt") now answers the question right before it: it passes the one owner call on exactly the ids that question asked about, once, instead of being refused and asked again.
- An auto batch that meets a merge hold set while it runs stops before the next merge and runs again after the hold; while merges are held, idle and jammed review tasks whose next step is a merge show as plain lines instead of waking the session.
- A jammed, unmerged partial delivery that merge would stop on now points at a context round, not at merge.
- A parked task whose worktree holds only its own track-result.md is brought up to date on its way back, a park whose end time has passed is lifted with the same check, and `merge --batch` names the fix round for a task back from a park with a conflict.
- A fix round the queue reserves for a task someone picked clears `picked_by`, so its next delivery and the monitor see the task again.
- The stuck sweep puts a first start that no agent took back to waiting once (no commits, no report, no or an empty worktree), so it no longer holds a run slot.
- `ravenseat tidy` and the sweep after a merge remove merge-state files of finished tasks and empty lock folders, and no longer keep old merged worktrees as "changed recently" because a link or a deleted file touched the folder.
- A batch merge whose red test is red on the base too now reports BASE-RED and blames no task, instead of blocking each task in turn.
- A delta review after a gate-red round gets the last review's findings in previous-findings.md (the gate brief goes in previous-gate.md), and says so in one line when there are none.
- `ravenseat decide` says so when the away-mode asks file cannot be read instead of staying quiet, and the cleanup sweep prints a line when a worktree stays behind without its shared links.
- `ravenseat cost` Waste section counts only the rounds and waits inside the report window, so long orchestrator sessions no longer inflate it; earlier rounds stay context for repeats and restarts.
- A fix round whose agent never started no longer raises a plateau question; resume prints a restart hint instead, and reads a round's findings file under the old name too.
- The gate precheck and the context pack now find changed and test files whose names hold non-ASCII letters or quotes.
- Receive's advice for a PARTIAL delivery now matches what merge does: it promises partial-auto only when no owner question or open review item stops the merge, and otherwise names the reason and --allow-partial.
- The pulse's auto batch now waits while another merge holds the merge lock instead of running merges that are all refused, and a fix round after a failed test is labelled gate-red, not gate-infra.
- A delta review whose previous findings file has gone missing now says the findings are unavailable and lists the open review items, instead of telling the reviewer the last review found nothing.
- Draft-result asks D and D+ tracks for the precheck like every other class, accepts a fix round's track name, keeps a hand-written report aside instead of asking for --force, and shows judgement JSON that parses; the mission's allowed queue commands now come from the push guard's own list.
- Round causes no longer class a timeout setting such as `timeout 0` as an environment failure, and findings with a role-prefixed id such as `reviewer-gap#1:M1` count toward the round's severity.
- Sync names a force-pushed origin/main, receive says when a task merges solo, run names the findings file it picked, and the stall watch tick's time limit ends its whole process tree.
- `ravenseat cost` counts the orchestrator's own session cost without its subagents, books a warm fix round as fix from its resume time, and names any main transcript it skipped for size.
- An automatic receive now ends in a clear state (completed, failed or lost) and its reviewer lines or READY TO MERGE show in the pulse; `ravenseat autonomy` counts eligible, started, completed, manual-first, skipped and failed per step.
- A review task with no agent no longer keeps waiting work from starting: a full review, domain or DB limit parks the oldest idle one, blocked tasks and open review items park too, a parked task frees its domain and DB slot, each pulse takes back files whose holder is done, and an automatic park never passes a hard lock.
- Board tips keep their screen-reader text current and a help popup's text is read when it opens; a Codex or Antigravity task shows no stale cost on the board; the push guard also catches a private file whose name holds a quote or a control character.
- A parked task that comes back (resume, fill's reclaim) gets the base merged into its branch when the trial merge is clean, or its next round names the conflicting files and merge --batch leaves it out; a worktree with uncommitted changes is never touched.
- A park whose end comes while another task holds one of its files, from the pulse or from fill, stays parked with its files released (a PARK END WAITS line) and claims them once that task is done, so two tasks never own one file; this also holds with autonomy.transitions off.
- A late-started agent whose files were taken meanwhile gives its own ACTION LATE START line naming the agent and the holder, which counts as a pulse action so `wait --pulse` wakes for it, also for a held task; a round reservation past its reservation time no longer keeps a task from the auto park.
- A review task whose reviewer still runs is not auto parked, a hand `continue` or board continue is not parked again by the next pulse while the same wait is open (an AUTO-PARK SKIPPED line names its files), and a new hand park ends that skip.
- The board's continue of a review task runs the continue claim check, and `edit` and the board's edit form work on an auto-parked task.
- A legacy autonomy park whose proof key is gone, and an auto park at a fix-round cap, continue once the owner answers the question they wait on; the CLEARED line names the answer.
- A reviewed task taken back from a park is checked against the base but not synced outside resume, so its review and green gate stay on its tip; resume saves a gone agent's work before the re-entry check, refuses a task an owner's park holds, and lifts any other park.
- A running or review task whose agent is gone frees its run slot and keeps its file claim, a fix round that never got an agent no longer keeps its task from an auto park, and a task the queue parked itself keeps its RESUME, STUCK and IDLE lines and counts toward the MERGE BATCH line.
- A running track whose track-result.md is not a delivery no longer holds its slot with no line: the pulse names it in its SILENT or ENDED line with the next step.
- An automatic receive records the tips it gates and reads the task as queue.json has it at its end, so a later receive on a moved tip is not stopped by ALREADY RECEIVING and a late end is not marked failed; a pulse-check from a track worktree shows RUN lines without marking them said.
- The owner record shell check reads a brace list and a Windows 8.3 short name as the paths they stand for, an everyday owner line ("Yes, add it to the plan for Q-12") passes resolve on the id it names, and a hyphenated label in a label flag is no longer read as an id.
- The push guard checks a push from a source to a branch the checkout lacks (`git push origin <sha>:refs/heads/batch/...`) on the commits the remote lacks, so the CI proof push is no longer denied with "could not read"; a source git cannot read is still denied.
- With push.fullGateAsk off, a tip with no full or CI proof is still stopped by the pre-push record.
- CI no longer turns a run cancelled by a newer push into a red ci-ok or shards-complete, a failed dedupe job no longer starts shards-complete, the CI watch asks gh for the push remote's repo, and in away mode the owner-record ask of the push and write guards is queued for the owner instead of leaving a dialog.
- The auto batch's single-task merges run with --without-fill, a merge whose fill ends on a drained queue or a merge hold (exit 15) counts it as "no new ones" and leaves no merge state, and a done step that fails after a partial split exits 19 with the state kept for `merge <id> --resume`.
- A cut-off batch merge whose tasks are all done no longer blocks every merge, and with merge.maxTracks a full batch that did not land is not run again until the base moves.
- A gate run that waits for a gate slot keeps its evidence window open, and a gate run under `merge --wait` or `receive --wait` writes a progress line every 5 minutes, so it is no longer read as tampered or STALLED.

### Hardened
- The automatic pulse steps (autonomy.transitions) only continue a park they made themselves, leave held or busy tasks alone, report a defer that moved nothing as failed, check the red run's own gate evidence before a fix round, and do nothing when pulse-check runs from a track worktree.
- The background tidy sweep leaves worktrees you made by hand outside .claude/worktrees for tidy --execute; the Antigravity read check refuses writing flags after `--` again; a quoted note that names a shell function no longer asks for approval; the STALL line returns when an agent dies after idle-ok, and the idle-ok log names who marked and stays capped.
- An override keeps its question while the queue-work allow rules Ravenseat wrote are still in place, even after the switch was turned off by hand without a sync; doctor's permissions row names both switches when both are off.
- The owner dialog for `apply --file` and `decide --apply` shows the file's short sha256, and `--digest <hex>` makes the command refuse a file changed after the dialog.
- A hand process kill in the main session (taskkill, Stop-Process, kill <pid>) and a redirect into a file are now turned back at once with the way around instead of waiting in a permission dialog, in PowerShell too; every such deny names the hidden switch guards.promptShape that turns it off.
- An owner call now passes on your chat line only when that line is your newest and names every id the call acts on; a stale, used or unnamed line is refused with text instead of a permission dialog, and hand-backs, task notifications and system reminders no longer count as your newest line.
- The auto park labels `auto-unblock` and `autonomy` cannot be written by hand: park, edit, edit-many, the board, add, import, pick and `resolve --by` refuse them in any case and spacing, and resolve refuses before anything is resolved.
- An agent that starts late on an auto-parked task takes its files back only when no other active task holds one.
- The re-entry sync never moves a branch when the worktree list cannot be read, or while a receive, merge or batch merge runs for it.
- The private path, queue data and secret checks of the push guard read what each refspec sends, also for `feat:main`.
- A gate run file whose writer cannot be checked is kept aside in gate-evidence.d/unverified and not read as evidence, and a held evidence lock gets a 2 s second look.
- An owner entry a lost dequeue left in the input queue stops holding owner calls after 10 minutes.

### Added
- `ravenseat pause --merges` holds only the merges while a push is tested (one MERGE HOLD line, exit 15); everything else keeps running, `pause --merges --off` lifts it, and it ends by itself after 2 hours.
- `ravenseat resume --test-level lint` gives a hotfix or fix-round agent the lint rules: lint and its own new or changed test files once at the end, no gates and no other tests.
- Every bar and line chart on the board's Statistics tab has a "Values per day" fold, so each day's value is reachable by keyboard and screen reader, not only on hover; money on the board now reads "$11.82" like the chart axes.
- The context pack a track starts with now maps Python, Go and Rust files too: public definitions with their line, and test files named the language's way (test_x.py, x_test.go, tests/x.rs).
- Every automatic pulse decision (act, noop or skip) is logged with its reason in auto-transitions.log.jsonl, a new skip prints `AUTO SKIP <id> (<step>): <reason>` once, and `ravenseat autonomy [--task] [--since] [--skips] [--json]` shows the decisions with the mode, state file health and lock holder
- Pulse-check says `STALL <n> min` when nothing in the queue has moved for `stall.minutes` (default 20) while work could run, and `ravenseat idle-ok --reason "<why>"` silences it until the state changes.
- Receive runs the base version of each changed existing test file against the delivered code in a temporary copy; a red old test gives a warning, a Regression section in the review package and a finding row, and adds the tests reviewer when the report has no Test changes line.

## 0.30.0 (2026-12-16)

**Fewer stops that wait on you: `ravenseat run stop` ends a stale run without a dialog, the pulse parks and resumes held tasks by itself, and away mode files its stops as morning decide items. Local test runs are faster; the heavy end-to-end tests run in CI.**

### Changed
- The queue, setup and add-to-queue skills keep a short core and read their long text from docs/queue only when a step needs it, so a long orchestrator session carries about 30k bytes less after each compaction; long skill descriptions are shorter.
- Reviewers answer only the acceptance IDs a task lists (no done-command verdict without one), drop a suspicion only when disproved instead of lowering it, read the package in one order, and give door and blast radius only where asked.
- `gates --full` runs a thorough level (every E2E test locally) by itself on a large push batch, and `--thorough` forces it; the standard level now picks the local E2E tests by risk, not by run time, and the heavy ones run in CI (`heavyCoreToCi` in scripts/e2e-risk.json).

### Added
- Ravenseat cost shows a Waste section with the orchestrator rounds that only repeat or fix a failed call (OWNER deny repeats, --wait restarts, pulse-check exit 13, guard denies, guessed commands), with rounds and cache read per category.
- `ravenseat cost --context` shows what each tool result costs while it stays in context (size times the later model calls before the next compaction), per compaction period, with the top 8 sources, avoidable repeats and cost per call by context size; the rounds and rework lines also count corrected tool calls per task.
- Autonomy.transitions (off by default): with safe or full, pulse-check receives a finished delivery by itself when its RESULT line's head= matches the branch tip, once per delivery; the track report's RESULT line now carries head=<sha>.
- With autonomy.transitions at safe or full, pulse-check moves the deferrable LOW findings into the batch task by itself once every reviewer answered with only such LOWs on a DONE delivery (once per branch tip)
- With autonomy.transitions full, merge applies a track's exact-text WIRE lines outside the protected paths by itself, in the merge staging copy after a green quick gate there, and closes them with that commit; a red gate leaves the base untouched and the items open
- With autonomy.transitions on, pulse-check sends the fix round 1 that receive prepared (a START FIX line) only when gate evidence shows the failing test files green on the current base; a red also red on base, unknown files or round 2 and later stay the orchestrator's.
- `ravenseat cost --polls [--since 7d] [--json]` shows where agents kept checking a running test's output: episodes of 5 or more checks in 60 s, their checks, poll-only requests and cache read, series lengths, every agent type and top tracks, with the orchestrator's own pulse-check, status and state calls on a separate line and a warning when the read budget cut coverage.
- Track agents that check the same running test log four times within a minute get one short hint to wait for the completion notice or continue other work, and the track instructions now say not to poll redirected test logs.
- `ravenseat triage <id> --compare --agent <id>` reads the triage helper's logged answer and shows what would be recorded and the base commit it was judged on; an answer on a moved base asks for a new triage, and nothing is written.
- With autonomy.transitions on, the pulse resumes an idle merged partial when a slot and its files are free, parks a review task that has waited on the owner for over 30 minutes while it blocks other work, continues it on the answer, and keeps a hold in place while its files are held elsewhere.
- In away mode `ravenseat merge` files an owner-only stop (red base, red gate, partial, secret, focus, catalog, guard) as one morning decide item and prints FILED stop-<task>-<kind>; the same stop again files nothing.
- `ravenseat run stop <run-id>` stops a background run and its whole process tree without a permission dialog, and a receive on a moved branch tip stops the stale run of the same task by itself.
- A red CI watch (`push-check --watch-ci`) writes one short, redacted failure file ci-red-<sha7>.md with the failed job, test names, at most 20 error lines and the gh command for the full log, and names it on its last line.

### Hardened
- Owner calls such as `focus add... --by owner`, park, pause, resume, rank, set, start, block, unblock, triage, qa, review-item, wiring, relay and add now get the --owner-said fix line at once instead of a permission dialog, and pass on the owner's quoted chat line; file grants of guard, config or protected files still keep their stop.

### Fixed
- A report without a RESULT line after a PARTIAL delivery keeps the PARTIAL merge stop; only one `merge --batch` runs at a time; the batch plan's SOLO line no longer suggests a merge after "receive first"; the review gate names a reviewer whose report is bound to another round.
- Gate and inspection tasks each own one new test file under tests/guards/ instead of the whole folder, so they can run at the same time; a folder claim that blocks a file now says which folder and asks to narrow it.

## 0.29.0 (2026-12-15)

**A short check before each push: `ravenseat prepush` runs the heavy tests your batch touches, and with CI proof on a push waits until it is green on exactly the commit you push. One switch turns the wait off.**

### Added
- `ravenseat prepush` runs `push.prepush` on a clean tree and records the result for the tip; with CI proof on, a push of the base waits for a green run on exactly that tip. `push.prepushRequired` (on by default, with the push settings) turns the wait off.
- `test-changed --prepush` runs the heavy end-to-end and heavy red-team tests the unpushed batch reaches through its imports, so a check before push catches what only CI ran before.
- Test picks log a second time estimate from measured per-file test times beside the current one, and each gate run logs its five most costly end-to-end files with the reason they were picked; a pick too long for the command line now plans and prices the set it really runs

### Fixed
- A fix round no longer asks the agent to run the quick gate that receive runs anyway, and a changed heavy red-team test now runs in its own test run instead of being left out with a green result.

## 0.28.1 (2026-12-15)

**Fewer pop-up questions: one chat line from you now carries a whole as-recommended round, so the queue keeps moving while you are away. Pushes, deploys, permission grants and merge overrides still ask you.**

### Added
- `ravenseat bisect --cmd "<command>"` finds which merge broke the main branch, names its task and prints the ready `ravenseat undo <id>` line. It works in a separate copy, never in your checkout.
- A red full test run now reruns only the files that failed.
- `ownerQuestions.ack` has three modes: off, remind and strict. Remind adds a reminder to each of your messages and never blocks a step; `true` in an old config still means strict.

### Changed
- One chat line from you is now enough for a routine round: approve, continue, edit, limit and `decide --apply-recommended --ids` pass on your latest message, once per call. A guard time-out is refused with a fix line instead of a dialog.
- An edit that grants a task a plain file passes on your chat line; a folder, a protected file or an odd path spelling still asks you.

### Fixed
- A review finding repeated in a later round joins its earlier item, so closing that item clears the merge stop for the new round too.
- `receive` checks the branch exactly as it was when it started. If the branch changes during receive, it stops with SUPERSEDED and records nothing, so run it again.

## 0.28.0 (2026-12-15)

**The queue no longer gets stuck: a task that waits on you steps aside so other work can start, a task only holds the files it really changed, and a half-finished task can be merged while the rest goes back in the queue. Fewer settings, fewer pop-up questions, and sturdier safety guards.**

### Added
- Soft locks: two tasks may now work on the same ordinary file at once (`locks.mode soft`). Migrations, protected files and your own hard list still keep tasks apart.
- `ravenseat status` shows what is running right now: test runs, agents, and what each active task waits for.
- `ravenseat sync` brings your main branch up to date when someone else pushed, safely (never a rebase or force).
- A stall watch: `pulse-check --stale` and a scheduled check tell you when the orchestrator has gone quiet.
- When you are away, a merge that needs your yes becomes one item in your morning decisions, and the queue moves on to other work.
- `ravenseat heavy --now` runs a few named test files at once, without waiting for a free slot.
- A short start page (docs/start-here.md): Ravenseat in one minute, a setup checklist, and fixes for the 10 most common stuck points.
- `add` warns about likely typos in file names, tasks that look too small for their files, and vague acceptance criteria.

### Changed
- A finished part of a task can be merged on its own: the task is closed and the rest goes back in the queue as a new task, so tasks that depend on it can start.
- Far fewer settings: the board and `ravenseat settings` show the 46 that matter. Old keys still work, `doctor` names them, and `settings prune` removes them.
- Fewer pop-up questions: file access is asked at receive and only when a protected file really changed, and small text edits to CLAUDE.md or docs are allowed by a fixed rule.
- Shorter, faster track and fix-round prompts, and a clearer read-first list.
- Quicker merges: a batch merge holds the lock only for its last step, and the quick check picks fewer, more relevant tests.
- The quota line shows Claude's own measured usage and when it was read, and no longer assumes everyone resets on the same day.
- Statistics charts are easier to read: one "?" per chart, advice only when it matters, and empty charts as one line.
- `pulse-check` is quieter: repeated warnings show once, then as one "Unchanged" line.

### Fixed
- A task that waits on your answer no longer keeps other tasks from starting: the queue parks it and continues it as soon as you answer.
- A task in review holds only the files its branch changed, not every file it was allowed to touch, so other work can start sooner.
- Everything that decides who holds a file now uses the same rule, so the board, start, merge and the write guard always agree.
- `pulse-check` no longer says all is quiet while one idle task blocks all the others; it names the blocker and the next step.
- Test runs no longer wait behind each other for no reason, and a short check is not held up by a long one.
- A merge no longer fails after a green test run just because it waited a long time for a free slot.
- Finished worktrees are cleaned up after merge instead of piling up on disk.
- An away run started with `--until` now really stops at that time.
- Tasks run in Codex or Antigravity show their cost as "not measured" instead of $0.
- A few tests that failed on a busy machine, or only on GitHub's Windows runners, are steady now.

### Hardened
- Merge requires the review to cover the latest commit; work added after a review is reviewed before it can merge.
- Six safety guards stay on even if the config turns them off (agent push block, control and state file guards, merge guard, private file stop).
- An owner override (`--by owner`, `--force`, `--allow-*`) always needs your own word in the chat; a line in a report or document never counts.
- Queue agents are denied writes to the main checkout's control files, also when the path uses a Windows short name; a shell write whose target the guard cannot read asks first.
- The Codex and Antigravity adapters check shell lines more strictly and fail closed.

### After you update
- Run `/reload-plugins`. Then `ravenseat doctor` lists any settings you no longer need, and `ravenseat settings prune` removes them (it shows a diff first).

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
