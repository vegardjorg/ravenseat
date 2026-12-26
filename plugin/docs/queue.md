# The work queue (`ravenseat`)

What do you want to do?

| You want to | Say to Claude | Look it up |
|---|---|---|
| Add work | "Add to the queue: fix the trial banner for paid subscribers" | [Tasks](queue/tasks.md#from-your-words-to-the-card) |
| Find out why something waits | "What is it waiting for?" | [When something stands still](queue/limits-and-safety.md#when-something-stands-still) |
| Understand a result | "What ran on this change, and did it pass?" | [What green means](queue/checks-and-gates.md#what-green-means) |
| Change a setting | "Which setting controls this, and what is it now?" | [Configuration](queue/configuration.md#configuration) |

An idea for later is in the [plan register](plan-register.md), and a decision that should last is in the
[project catalog](catalog.md).

## What survives a new chat

The queue is a JSON file (`scripts/.queue/queue.json`, gitignored), so it is still there when the orchestrator's chat is
compacted or restarted. A new chat can read back:

- the tasks, with their status, dependencies, files and criteria;
- the questions to you and the answers you gave;
- the projects, the limits and the cost data;
- the plans, from `plans.json` in the same folder, and the design choices, from the catalog in your repo.

What you only said in the chat is not in any of them. Ask Claude to save it as a task, a plan or a decision. The folder
is on this machine only, since git ignores it.

## Commands and files

Every command is `ravenseat <command>`. `ravenseat help` prints the key commands in four groups (Get started, Daily,
Owner, Orchestrator), `ravenseat help all` the full usage list (the comment at the top of `queue.mjs`, with the internal
scripts under their own heading), and `ravenseat help <command>` one command in full (or a script's header). A mistyped
command gets one line with the closest match: `Unknown command "shwo". Did you mean "show"? See ravenseat help.` (exit 1).
The texts and the suggestion live in `lib/cliHelp.js`. The command table is in
[Everyday commands](queue/commands.md#everyday-commands). In the code, `scripts/orchestrator/queue.mjs` holds the dispatch on the command word (the usage text is one file per command in `scripts/orchestrator/usage/`), and each command's
code is in `scripts/orchestrator/cli/` (one module per area, the shared state in `cli/context.mjs`).

Writes happen under a file lock (atomic `mkdir`) and via temp file plus rename, so two writers (the orchestrator and
a track adding a proposal) cannot corrupt the file. `ravenseat undo` undoes the last change.

This page is the index. The reference is split into one file per topic in `queue/`, so a reader (or an agent) opens
only the part it needs.

## Topics

| File | What it covers |
| --- | --- |
| [Tasks](queue/tasks.md) | The task fields, task links, the description, tasks for another client and GitHub issues. |
| [The done command](queue/done-command.md) | The done command, the fix-round cap and the locked finish line. |
| [Plan quality](queue/plan-quality.md) | Plan review, riskiest assumption first, start checks, decided for you, door and blast radius. At `add` the acceptance criteria are linted (rules AC1-AC6, one WARNING line naming each rule id, never a refusal; `lib/criteriaLint.js`). |
| [Everyday commands](queue/commands.md) | The command table, forecast, schedule, cost estimates, auto-accept and follow-up entries. `wait --pulse` replaces a timed pulse prompt. |
| [Checks and gates](queue/checks-and-gates.md) | No checks yet, the Checks tab, kickstart, known bugs as gates, red on base, repeats, hand reviews, flaky and empty gates, scope notes. |
| [Limits and safety](queue/limits-and-safety.md) | Limits, the heavy-gate queue, the wait mode, temp folder, processes, the clean copy, git hooks, control files, overrides, your Claude setup. |
| [Configuration](queue/configuration.md) | Every setting with its default, one table per category. |

Plain phrases ("I'm leaving", "back", "cut to 2 tracks", "stop new tasks") are in [Limits and safety](queue/limits-and-safety.md#limits-and-safety).

An owner decision for a track that is already running: `ravenseat relay <id> "<line>" --by owner` prints `Owner (mark <m>): <line>` with the owner mark of the task's current round (lib/ownerMark.js) for the orchestrator to send with SendMessage, and records the words on the task; the key never leaves the tool.

New test files count as owned: a test file a track adds directly in a `__tests__/` folder (`*.test.ts`, `.js` or `.mjs`; fixed patterns, no setting) counts as owned at merge when the task owns at least one non-test file. The merge prints a NOTE naming them instead of a drift warning, and the review package's drift count leaves them out too. Never on the floor (`.claude/` and the other always-protected paths); protected paths, migrations and a folder another active task still claims stop first, and a changed, renamed or copied test file still drifts.

## Regression check of changed tests

At `receive`, the merge-base version of each existing test file the branch modified (not added, not deleted) runs
against the delivered tip, each file on its own, in a temporary copy of the tip (never the track's worktree, never
committed), with the project's test command for named files (`tests.runFiles`, else `gates.redOnBase`). The copy and all
the runs together have 60 s (less when `baseGate.timeoutSec` is shorter), and a file the project has measured as slower
than that is not started. The copy's test files are read once first (at most 15 s of the 60), since a new copy's first
reads can be slow. Old file green: the change was tidying, one INFO line. Old file red: what the test
expects changed; the WARNING names the failing tests and their first assertion line, 00-package.md gets a "Regression"
section, the finding log gets a row (`test-weakening`, excerpt `regression: ...`), and a file with no
`Test changes: <file> | <why>` line in `track-result.md` adds `reviewer-tests` to the review. An old file that did
not run (a removed helper, a renamed module, too slow, the 60 s ran out, no test command) is a `not run: <reason>` line,
and the "Regression" section names it and asks for its `Test changes` line. Always on, a warning only, never a stop, and there is no setting. Code: `lib/testRegression.js`, called from
`cli/merge/receiveChecks.mjs` (`regressionCheck`).

## Category briefs

Short checklists you keep in `docs/queue/briefs/` (`.ravenseat/queue/briefs/` in the one-folder layout), one Markdown
file per brief: a frontmatter with `id` (else the file name up to the first `-`), `title`, and `applies` (the
catalog's dimensions and matching: class, domain, project, feature, label), `paths` or `always: true`, then at most 12
lines. `paths` is a list of globs, such as `["src/auth/**"]`: the brief is also chosen when one of them matches a file in
the task's `owned_files`, `shared_patch` or `reads` (a folder entry there does not count). A `paths` that is not a list
of strings is ignored. `ravenseat doctor` gives one WARN per path that matches no tracked file (the file was moved or
split), with the brief's file name; it is a warning only and changes nothing about which briefs are chosen.
A track's mission gets a "Briefs for this task" section after the acceptance criteria, chosen from the task's fields
only (never from the mission text). At most 3 briefs and 600 tokens; over that the most specific match wins (label,
feature, project, domain and paths, class, then always) and the heading names what was cut. The review package lists the ids
the track got, so a finding can cite "brief R item 2". Always on with these fixed limits, no setting; without the
folder nothing is added. The folder is a protected path: a track never edits its own rules. This repo ships R (ready
check), P (project standard work), G (label gate), V (label visual) and S (domain guards, hooks, push, or the files
that read shell lines and approvals). Code: `lib/briefs.js`.

## Where each section went

Every section of the former single page, in its old order, and its place now.

| Old section | New place |
| --- | --- |
| The work queue (introduction) | This page |
| A task | [queue/tasks.md](queue/tasks.md#a-task) |
| &nbsp;&nbsp;Tasks for another client | [queue/tasks.md](queue/tasks.md#tasks-for-another-client) |
| &nbsp;&nbsp;Task links | [queue/tasks.md](queue/tasks.md#task-links) |
| &nbsp;&nbsp;The description | [queue/tasks.md](queue/tasks.md#the-description) |
| &nbsp;&nbsp;GitHub issues | [queue/tasks.md](queue/tasks.md#github-issues) |
| &nbsp;&nbsp;&nbsp;&nbsp;Writing to GitHub: issue comments, the batch PR and release notes | [queue/tasks.md](queue/tasks.md#writing-to-github-issue-comments-the-batch-pr-and-release-notes) |
| The done command and the fix-round cap | [queue/done-command.md](queue/done-command.md#the-done-command-and-the-fix-round-cap) |
| &nbsp;&nbsp;The finish line is locked after the start | [queue/done-command.md](queue/done-command.md#the-finish-line-is-locked-after-the-start) |
| Plan quality before and during a track | [queue/plan-quality.md](queue/plan-quality.md#plan-quality-before-and-during-a-track) |
| &nbsp;&nbsp;Plan review before a risky task | [queue/plan-quality.md](queue/plan-quality.md#plan-review-before-a-risky-task) |
| &nbsp;&nbsp;Riskiest assumption first | [queue/plan-quality.md](queue/plan-quality.md#riskiest-assumption-first) |
| &nbsp;&nbsp;Checks before a task starts | [queue/plan-quality.md](queue/plan-quality.md#checks-before-a-task-starts) |
| &nbsp;&nbsp;Decided for you | [queue/plan-quality.md](queue/plan-quality.md#decided-for-you) |
| &nbsp;&nbsp;Door and blast radius | [queue/plan-quality.md](queue/plan-quality.md#door-and-blast-radius) |
| Everyday commands | [queue/commands.md](queue/commands.md#everyday-commands) |
| &nbsp;&nbsp;Forecast | [queue/commands.md](queue/commands.md#forecast) |
| &nbsp;&nbsp;Schedule | [queue/commands.md](queue/commands.md#schedule) |
| &nbsp;&nbsp;Cost estimates and calibration | [queue/commands.md](queue/commands.md#cost-estimates-and-calibration) |
| &nbsp;&nbsp;Auto-accept of proposals | [queue/commands.md](queue/commands.md#auto-accept-of-proposals) |
| &nbsp;&nbsp;Follow-up entries | [queue/commands.md](queue/commands.md#follow-up-entries) |
| When a project has no checks | [queue/checks-and-gates.md](queue/checks-and-gates.md#when-a-project-has-no-checks) |
| &nbsp;&nbsp;The Checks tab and `ravenseat checks` | [queue/checks-and-gates.md](queue/checks-and-gates.md#the-checks-tab-and-ravenseat-checks) |
| &nbsp;&nbsp;Kickstart | [queue/checks-and-gates.md](queue/checks-and-gates.md#kickstart) |
| &nbsp;&nbsp;Known bugs become gates | [queue/checks-and-gates.md](queue/checks-and-gates.md#known-bugs-become-gates) |
| &nbsp;&nbsp;Red on base | [queue/checks-and-gates.md](queue/checks-and-gates.md#red-on-base) |
| &nbsp;&nbsp;&nbsp;&nbsp;A fix needs a red test first | [queue/checks-and-gates.md](queue/checks-and-gates.md#a-fix-needs-a-red-test-first) |
| &nbsp;&nbsp;Repeats on class and area | [queue/checks-and-gates.md](queue/checks-and-gates.md#repeats-on-class-and-area) |
| &nbsp;&nbsp;Reviews you run by hand | [queue/checks-and-gates.md](queue/checks-and-gates.md#reviews-you-run-by-hand) |
| &nbsp;&nbsp;Flaky gate commands | [queue/checks-and-gates.md](queue/checks-and-gates.md#flaky-gate-commands) |
| &nbsp;&nbsp;Green, but no tests ran | [queue/checks-and-gates.md](queue/checks-and-gates.md#green-but-no-tests-ran) |
| &nbsp;&nbsp;Reuse and scope notes | [queue/checks-and-gates.md](queue/checks-and-gates.md#reuse-and-scope-notes) |
| Limits and safety | [queue/limits-and-safety.md](queue/limits-and-safety.md#limits-and-safety) |
| &nbsp;&nbsp;The queue for heavy gates | [queue/limits-and-safety.md](queue/limits-and-safety.md#the-queue-for-heavy-gates) |
| &nbsp;&nbsp;Long calls: the wait mode | [queue/limits-and-safety.md](queue/limits-and-safety.md#long-calls-the-wait-mode) |
| &nbsp;&nbsp;The temp folder | [queue/limits-and-safety.md](queue/limits-and-safety.md#the-temp-folder) |
| &nbsp;&nbsp;Processes Ravenseat starts | [queue/limits-and-safety.md](queue/limits-and-safety.md#processes-ravenseat-starts) |
| &nbsp;&nbsp;The clean copy | [queue/limits-and-safety.md](queue/limits-and-safety.md#the-clean-copy) |
| &nbsp;&nbsp;Git hooks and config | [queue/limits-and-safety.md](queue/limits-and-safety.md#git-hooks-and-config) |
| &nbsp;&nbsp;The main tree's control files | [queue/limits-and-safety.md](queue/limits-and-safety.md#the-main-trees-control-files) |
| &nbsp;&nbsp;The main session's overrides ask you (when you turn it on) | [queue/limits-and-safety.md](queue/limits-and-safety.md#the-main-sessions-overrides-ask-you-when-you-turn-it-on) |
| &nbsp;&nbsp;Your own Claude setup | [queue/limits-and-safety.md](queue/limits-and-safety.md#your-own-claude-setup) |
| Configuration | [queue/configuration.md](queue/configuration.md#configuration) |
| &nbsp;&nbsp;Project and git | [queue/configuration.md](queue/configuration.md#project-and-git) |
| &nbsp;&nbsp;Limits and cost | [queue/configuration.md](queue/configuration.md#limits-and-cost) |
| &nbsp;&nbsp;Machine load | [queue/configuration.md](queue/configuration.md#machine-load) |
| &nbsp;&nbsp;Gates | [queue/configuration.md](queue/configuration.md#gates) |
| &nbsp;&nbsp;Tests and evidence | [queue/configuration.md](queue/configuration.md#tests-and-evidence) |
| &nbsp;&nbsp;Checks tab and learning | [queue/configuration.md](queue/configuration.md#checks-tab-and-learning) |
| &nbsp;&nbsp;File and read guards | [queue/configuration.md](queue/configuration.md#file-and-read-guards) |
| &nbsp;&nbsp;Command and secret guards | [queue/configuration.md](queue/configuration.md#command-and-secret-guards) |
| &nbsp;&nbsp;Permission prompts | [queue/configuration.md](queue/configuration.md#permission-prompts) |
| &nbsp;&nbsp;Merge and push | [queue/configuration.md](queue/configuration.md#merge-and-push) |
| &nbsp;&nbsp;Private and sharing | [queue/configuration.md](queue/configuration.md#private-and-sharing) |
| &nbsp;&nbsp;Review and agents | [queue/configuration.md](queue/configuration.md#review-and-agents) |
| &nbsp;&nbsp;Scope and catalog | [queue/configuration.md](queue/configuration.md#scope-and-catalog) |
| &nbsp;&nbsp;Board and advice | [queue/configuration.md](queue/configuration.md#board-and-advice) |
| &nbsp;&nbsp;Cloud | [queue/configuration.md](queue/configuration.md#cloud) |
| &nbsp;&nbsp;Plans and focus | [queue/configuration.md](queue/configuration.md#plans-and-focus) |
| &nbsp;&nbsp;History and storage | [queue/configuration.md](queue/configuration.md#history-and-storage) |

## Old links

Other pages linked these sections of the single page. Each heading keeps that link working and points to the new place.

### A fix needs a red test first

Moved to [queue/checks-and-gates.md](queue/checks-and-gates.md#a-fix-needs-a-red-test-first).

### Auto-accept of proposals

Moved to [queue/commands.md](queue/commands.md#auto-accept-of-proposals).

### Board and advice

Moved to [queue/configuration.md](queue/configuration.md#board-and-advice).

### Configuration

Moved to [queue/configuration.md](queue/configuration.md#configuration).

### Cost estimates and calibration

Moved to [queue/commands.md](queue/commands.md#cost-estimates-and-calibration).

### Decided for you

Moved to [queue/plan-quality.md](queue/plan-quality.md#decided-for-you).

### Door and blast radius

Moved to [queue/plan-quality.md](queue/plan-quality.md#door-and-blast-radius).

### GitHub issues

Moved to [queue/tasks.md](queue/tasks.md#github-issues).

### Known bugs become gates

Moved to [queue/checks-and-gates.md](queue/checks-and-gates.md#known-bugs-become-gates).

### Limits and safety

Moved to [queue/limits-and-safety.md](queue/limits-and-safety.md#limits-and-safety).

### Long calls: the wait mode

Moved to [queue/limits-and-safety.md](queue/limits-and-safety.md#long-calls-the-wait-mode).

### Plan review before a risky task

Moved to [queue/plan-quality.md](queue/plan-quality.md#plan-review-before-a-risky-task).

### Project and git

Moved to [queue/configuration.md](queue/configuration.md#project-and-git).

### Repeats on class and area

Moved to [queue/checks-and-gates.md](queue/checks-and-gates.md#repeats-on-class-and-area).

### Reuse and scope notes

Moved to [queue/checks-and-gates.md](queue/checks-and-gates.md#reuse-and-scope-notes).

### Reviews you run by hand

Moved to [queue/checks-and-gates.md](queue/checks-and-gates.md#reviews-you-run-by-hand).

### Task links

Moved to [queue/tasks.md](queue/tasks.md#task-links).

### Tasks for another client

Moved to [queue/tasks.md](queue/tasks.md#tasks-for-another-client).

### The done command and the fix-round cap

Moved to [queue/done-command.md](queue/done-command.md#the-done-command-and-the-fix-round-cap).

### The queue for heavy gates

Moved to [queue/limits-and-safety.md](queue/limits-and-safety.md#the-queue-for-heavy-gates).

### When a project has no checks

Moved to [queue/checks-and-gates.md](queue/checks-and-gates.md#when-a-project-has-no-checks).
