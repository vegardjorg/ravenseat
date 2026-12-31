# Ravenseat

[![CI: tests on Linux and Windows](https://github.com/vegardjorg/ravenseat/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/vegardjorg/ravenseat/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Good old software engineering for Claude Code, Codex and Antigravity.**

**Ravenseat is an open-source plugin for project management, parallel development and automated verification with AI coding agents.** Install it in your Git project and keep working in the chat you already use.

**Your project lives outside the conversation.** Ravenseat saves plans, tasks, decisions and test results on disk. Start a fresh chat, compact earlier or switch coding assistants without having to explain the project again.

Use one assistant for everything, or let Claude coordinate, Codex build and Antigravity review. Ravenseat schedules tasks, creates Git worktrees, runs your checks and merges changes locally. By default, you decide when to push.

Working on a larger project? Take a look at [Full mode](#lite-or-full). It's included and free.

**[Install Ravenseat](#quick-start)** · [How it works](#how-it-works) · [Model routing](#model-routing) · [Adversarial review](#automatic-adversarial-review) · [Token costs](#where-the-tokens-go)

Free and open source (MIT) · No Ravenseat account, telemetry or paid tiers · Use your existing coding subscriptions


https://github.com/user-attachments/assets/3631f402-eeef-43c9-98af-53ed688a2359

## Why I built Ravenseat

For seven months I worked with Claude Code every day in one large repo. I could follow each conversation just fine. Once I had several things going in parallel, I started losing track of the project as a whole.

Even a simple question like “Which findings from the last security review have we fixed?” meant digging through old chats. The more work I handed off, the more I had to keep in my head.

One long chat was easier to follow, but I was spending more and more tokens sending the same history back to the model. A fresh chat meant explaining the project again.

I built Ravenseat in that repo, one frustration at a time. I kept seeing other developers ask how to solve the same problems, so I pulled out the parts that worked across projects and open-sourced them. [The longer story](plugin/docs/why-i-built-it.md)

## How it works

> Fix the bugs we just discussed. Add a regression test for each one. Keep the redesign in the plan for later. Show me the tasks before you start.

Your assistant proposes a list of tasks. Each one can specify which files it needs, what has to happen first and how to tell when it's done. Ravenseat saves this list as the **queue**. Ideas you defer stay in the plan until you choose to work on them.

The assistant you talk to leads the work. That's the **orchestrator**. Say **“Start the queue.”** Once you confirm, it delegates tasks to agents and uses Ravenseat to track the results.

| Stage | What Ravenseat does |
|---|---|
| Schedule | Checks dependencies, priority, file ownership and available memory. Tasks that need exclusive access to the same file wait their turn. |
| Build | Creates a Git branch and worktree for each coding task, so agents can edit separate working copies of the same repository. |
| Verify | Runs your configured checks and records the commit SHA for each result. You can also assign an independent reviewer. |
| Repair | Sends failed work back to the builder on the same branch, with up to three repair rounds by default. |
| Merge | Checks for conflicts and merges locally. A lock keeps two merges from updating the base branch at once. |

If a task needs your input, independent work can continue. Ask **“What's waiting on me?”** to see which answer would unlock the most work. Ravenseat can park a stalled task, release its file reservations and check ownership and the current base branch again before it resumes.

**The conversation is the interface. The board is optional.** Ask “What changed while I was away?” or open [Since you left](plugin/docs/board.md#since-you-left) for completed work, repairs and estimated cost.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/dark-01-queue.jpg">
  <img src="assets/screenshots/light-01-queue.jpg" alt="Tasks in progress, awaiting review and completed">
</picture>

<details>
<summary>See which decision unlocks the most work</summary>

![Open questions and the tasks they block](assets/screenshots/light-03-dependencies.jpg)

</details>

<details>
<summary>See what happened while you were away</summary>

![Since you left: tasks merged, recovered without you and waiting on you, with the cost and the latest events](assets/screenshots/light-40-since-you-left.jpg)

</details>

### Plan as far ahead as you need

> Build the smallest useful version first. Ask me before continuing.

In [Full mode](plugin/docs/full-mode.md), a large plan can start with one or two tasks. When they're done, you choose whether to continue, adjust or stop.

Still thinking it over? Save the idea in the plan. No tasks are made and no agent starts.

### What needs a model?

Agents plan, write code and review changes. Local Node.js scripts handle task selection, Git operations and test runs. A ten-minute test can finish without the model spending tokens checking its progress.

## Lite or Full?

Both modes are free and included in the same installation. It's a project setting. Switch at any time without losing tasks, plans or history.

**Lite is the default for a quick start.** If you're working on a larger repository, managing several features in parallel or want more control over verification, consider starting with Full.

| Feature | Lite | Full |
|---|:---:|:---:|
| Persistent project and task state | ✓ | ✓ |
| Parallel agents and isolated Git worktrees | ✓ | ✓ |
| Automated checks and repair rounds | ✓ | ✓ |
| Project plans, decisions and board | ✓ | ✓ |
| Task risk classification and sizing | | ✓ |
| Feature focus and value-based prioritisation | | ✓ |
| Timeline and advanced project planning | | ✓ |
| Specialised reviewers and helper agents | Limited | ✓ |
| Stricter merge safeguards by default | | ✓ |

Switch to Full in chat:

> Switch this project to Full mode and walk me through the additional settings.

Or from the terminal:

```sh
ravenseat mode full
```

Switch back with `ravenseat mode lite`. Your existing work stays intact.

[Full mode explained](plugin/docs/full-mode.md) · [Configuration reference](plugin/docs/queue/configuration.md)

## Quick start

Pick the client you already use. Each can run the whole queue on its own. Codex and Antigravity work without Claude Code installed.

You'll need Node.js 20+ and a Git repository with at least one commit. Use Git 2.38+ for the full merge safeguards. There's no database or hosted service to set up.

Expand one set of instructions, then [try a change](#try-one-change).

<details>
<summary>Claude Code</summary>

Paste this as a message in Claude Code, or run the four commands in your project directory.

```text
Install Ravenseat for this project. Run these commands in order from the project directory.

claude plugin marketplace add https://raw.githubusercontent.com/vegardjorg/ravenseat/main/.claude-plugin/marketplace.json --scope project
claude plugin install ravenseat@ravenseat --scope project
claude plugin marketplace update ravenseat
claude plugin update ravenseat@ravenseat --scope project
```

Restart Claude Code, check `claude plugin list` and type `/ravenseat:setup`. Review the checks it found. The recommended Lite setup allows up to three concurrent tasks and makes a local setup commit.

Project installation updates `.claude/settings.json`. Setup creates `queue.config.json`, `CLAUDE.queue.md` and project guides, and adds ignore rules for local state and worktrees. Ask Claude to run `ravenseat setup --dry` for a preview.

Shared setup adds a reference in `CLAUDE.md`. The Local option uses `CLAUDE.local.md` and `.claude/settings.local.json` for personal instructions and settings. The queue configuration and guides remain project files.

To remove Ravenseat from a project, run `ravenseat setup --undo` for a preview and `ravenseat setup --undo --apply` to go ahead. Files you changed stay, and so do your queue and plans. Then run `claude plugin uninstall ravenseat@ravenseat --scope project`. [Installation options](plugin/docs/guide.md#which-scope)

</details>

<details>
<summary>Codex CLI</summary>

Run once per machine, outside your project.

```sh
git clone https://github.com/vegardjorg/ravenseat.git
node ravenseat/scripts/install.mjs --user
```

Open a new terminal in your project and run `ravenseat setup --client codex --apply`. This updates project files and your shared Codex configuration. Review and commit the project files, then run the following commands.

```sh
ravenseat init
ravenseat open-codex
```

`open-codex` starts a session Ravenseat can wake when work arrives. Choose **Review hooks** at startup or open `/hooks`, and check that each Ravenseat command points to `bridge.cjs`. Then press `t` on each one, or `t` in the list to trust them all. Guards become active after approval.

Then say **“Take over the queue.”** On Windows, set up the Codex sandbox to keep reviewers read-only. [Codex setup and permissions](plugin/docs/clients.md#start-with-only-codex)

</details>

<details>
<summary>Antigravity CLI</summary>

Run these commands once per machine, outside your project.

```sh
git clone https://github.com/vegardjorg/ravenseat.git
node ravenseat/scripts/install.mjs --user
```

Open a new terminal in your project.

```sh
ravenseat setup --client antigravity --apply
ravenseat init
```

**Review and commit the files created by `init`.** Start Antigravity with `agy` in the project and say **“Take over the queue.”** [Antigravity setup](plugin/docs/clients.md#start-with-only-antigravity)

</details>

### Try one change

Pick a bug you can reproduce and fill in the brackets.

> Add one task to the queue. When I [steps to reproduce], I get [actual result]. I expect [correct result]. Add a regression test and leave [related behaviour] alone.

Say **“Start the queue.”** Review the proposed work and confirm.

Want to look around first? Say **“Open the board”** and choose **Show demo board** in Settings. The demo uses fictional data and runs no agents or Git commands.

## Switch chats or coding assistants

A long conversation gets expensive to carry forward. A fresh one usually starts with you explaining the project again. Ravenseat keeps project and task state outside the conversation, in `scripts/.queue/` by default.

Hit a usage limit or want another model on the job? End the old session before handing over. Open the same project in another configured client and ask it to take over.

> Take over the queue. Show me what's running, what finished and what needs a decision before you start anything new.

The new session can inspect the queue, branches and deliveries, including work already in progress. In Claude Code, `/ravenseat:queue` starts this handoff. After compaction, active tasks, open questions and next steps come [back into the chat](plugin/docs/clients.md#when-codex-and-antigravity-compact).

### Keep decisions consistent across agents

Code can tell the next agent that you store dates in UTC. It rarely explains which bug led you to that decision. Save the reasoning in the [project catalog](plugin/docs/catalog.md) along with the files it applies to.

When a task starts, local code selects relevant conventions, decisions, reusable components and [checklists](plugin/docs/queue.md#category-briefs) based on its files and category. A database migration gets the migration checklist. A UI change might get a pointer to the date formatter you already use.

You can attach a check to a decision you've accepted. Ravenseat runs it on the lines each task adds and warns when one breaks it. You can also have it [stop the merge](plugin/docs/catalog.md#check-rules).

The catalog excerpt has a budget of about 1,500 tokens. Up to three checklists share another 600. Agents can look up the full entries when needed. After a refactor, `ravenseat catalog check` flags references to missing files or helpers.

## Model routing

Project state lives outside the chat, so the agent that plans a feature doesn't have to build or review it. Use a faster, cheaper model for routine changes and reserve your strongest models for difficult fixes, architecture and independent reviews. Set defaults by role in chat or on the **Routing** tab.

Here's one way to split the work across three subscriptions.

| Work | Example assignment |
|---|---|
| Plan the feature and coordinate delivery | Claude Code |
| Implement the changes | Codex |
| Investigate failures | Antigravity |
| Review individual changes | Claude Code |
| Review the combined changes before a push | Codex and Antigravity |

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/dark-39-routing.jpg">
  <img src="assets/screenshots/light-39-routing.jpg" alt="The Routing tab: one row per kind of work, with the client, model and company that does it">
</picture>

The board shows which clients are available, which model handles each role and which provider receives your code. In **Settings → Models**, choose a model and reasoning effort by task type. Override either for a single task.

**Make your own task types.** Choose who builds, who reviews and which checks run, for example a `docs` type on a cheaper model with one light reviewer. [Task types](plugin/docs/queue/configuration.md#your-own-task-types)

**Running low on quota?** Designate a spare client. When the primary reaches 90% of its reported quota, the spare can pick up eligible new tasks. Work already running stays with its original client.

[Client setup and permissions](plugin/docs/clients.md) · [Model and effort settings](plugin/docs/queue/configuration.md#limits-and-cost)

## Automatic adversarial review

One agent renames a field in an API response. Another builds a screen that expects the old name. Both test suites pass because the screen uses mock data.

Turn on **External review** to have one or two agents inspect the combined changes on your base branch. Pick a different provider for an independent review. Run it every 20 commits, choose another interval or trigger it during push checks, when the plan changes or after an investigation or complex task.

A separate agent checks the findings against the code. You get a single list with file locations, severity and suggested fixes. By default, you decide which findings become tasks.

Run a one-off review with two configured clients, even if automatic review is off.

```sh
ravenseat xreview now --agents codex,antigravity
```

[External review settings](plugin/docs/queue/checks-and-gates.md#external-review-of-the-base-branch)

## What a green check means

Make a test, lint command or database probe a **gate** and Ravenseat runs it independently of the builder. Inspect the result and the exact commit SHA on the board.

| Delivery status | Evidence |
|---|---|
| Verified | A configured check passed. |
| Audited | An agent reviewed the change, but no check ran. |
| Unverified | The change merged without either. |

<details>
<summary>See a finished task with its proof</summary>

![A finished task with its acceptance points and a history of the red check, the review, the repair round and the merge](assets/screenshots/light-41-finished-task.jpg)

</details>

### Would the new test have caught the bug?

Set `gates.redOnBase` to your test command. Ravenseat runs the changed tests on the delivered commit, then reruns each test file with the fix removed.

```text
Example: Saving an empty file preserves the file

With the fix       PASS
Without the fix    FAIL    File missing after save
```

Check that the test failed for the reason you expected. If every test passes both ways, [Red on base](plugin/docs/queue/checks-and-gates.md#red-on-base) warns you. Set `gates.redOnBaseStrict` to `true` to block fixes without a proven regression test. Only the owner can override this check, and Ravenseat records the override.

### Keep a growing test suite fast

Running every test after every small change gets slow, especially with several agents working at once. Set up targeted tests for each task and keep the full suite for before a push. With Vitest, `ravenseat kickstart gates` can propose that split for you.

Ravenseat warns you when a task adds far more test code than its change calls for. Statistics shows which checks are slow, flaky or haven't failed in 50 runs.

### When an agent keeps making the same mistake

An agent can overlook “keep UI imports out of the database layer” in `CLAUDE.md` or `AGENTS.md`. Put that rule in your linter and add the lint command to your merge checks. Ravenseat runs it independently of the agent that wrote the code.

Want to test the guard itself? `ravenseat guards prove G-<n>` introduces a specific regression in a disposable copy and checks whether the registered guard catches it.

In [Full mode](plugin/docs/full-mode.md), an optional gap reviewer checks the delivered change against each locked acceptance criterion.

Starting with few tests? Ask **“What checks are missing in this project?”** The **Checks** tab maps tests, linters and CI configuration. In Claude Code, type `/ravenseat:kickstart` for a guided walkthrough.

## Where the tokens go

Each turn in a long chat carries more history back to the model. Repeatedly checking a test log adds more turns. Ravenseat reduces both sources of overhead.

- **Keep less history in the chat.** With project state on disk, you can compact earlier and give each agent a brief specific to its task.
- **Keep raw logs on disk.** Supported test runs return a short failure report and a path to the full log.
- **Measure the rest.** `ravenseat cost` estimates cost per merged change. Use `--reads` for repeated reads, `--context` for expensive output and `--polls` for repeated status checks. A daily budget can pause new starts while active tasks finish.

Claude Code setup recommends a 300k context window. Codex setup uses 200k. Both preserve existing limits. For Antigravity, see [launch options](plugin/docs/clients.md#when-codex-and-antigravity-compact).

### What I measured across 290,177 turns

On the same project and model, **a turn in the earlier setup cost 2.4× as much in the main conversation and 1.9× as much for subagents** on average.

| Measurement | Sep 25–30 · near 1M | Oct 8–Nov 15 · 300k window |
|---|---:|---:|
| Main conversation · median context | 464k | 183k |
| Main conversation · cost per turn | $0.157 | $0.065 |
| Subagents · median context | 215k | 122k |
| Subagents · cost per turn | $0.109 | $0.056 |

*Claude Code with Opus 5.5, 2026, at API list prices. Caching and effort settings also changed in those weeks. Subagents at the same effort setting still became 50% cheaper per turn: [the comparison](plugin/docs/costs.md#the-same-effort-level-before-and-after).*

Saving the work on disk let me keep the context window small on a large project. [Full measurements, including a separate 19-day comparison of cost per commit against regular Claude Code at 300k](plugin/docs/costs.md)

<details>
<summary>Inspect costs by day, task and model (made-up demo data)</summary>

![The Statistics view with daily costs and estimated cost per merged task](assets/screenshots/light-38-statistics.jpg)

</details>

## How much gets done without you?

Running more agents helps until reviewing their work becomes your full-time job. Open **Statistics → Quality and autonomy** to see:

- your longest stretch without stepping in, and what got fixed along the way
- how often you edited a running task, per 10 merged tasks
- how much work needed another round, and defects found after a merge
- which reviewers find problems that lead to a fix
- which checks are slow, flaky or rarely catch anything

Use it to decide how many agents to run, which models to use and which reviews are worth keeping.

<details>
<summary>See the Quality and autonomy tab (made-up demo data)</summary>

![Statistics with fix rounds, review findings and work done without the owner](assets/screenshots/light-17-statistics-quality.jpg)

</details>

## Project management in plain English

> I use Ravenseat to build Ravenseat. I've typed the command to open the board fewer than ten times. That's about it. For almost everything else, I just talk to Claude.
>
> **Vegard Cowie Jørgensen**, creator of Ravenseat

| What you say | What your agent can do |
|---|---|
| “Break this feature into tasks and show me the plan before starting.” | Map out the tasks and show which ones depend on others. |
| “Find out why this test keeps failing. Leave the code alone.” | Prepare a read-only investigation. |
| “Run at most two tasks at a time.” | Set the concurrency limit. |
| “Stop starting new tasks. Let the running ones finish.” | Drain the queue. |
| “Remember why we store dates in UTC.” | Propose a design decision for the project catalog. |
| “Use our existing date formatter for exports.” | Add a reusable component to the catalog for relevant tasks. |
| “Finish the import feature first. Pause work on exports.” | Set a focus or pause an area of the project in [Full mode](plugin/docs/full-mode.md). |
| “Where did we spend the most tokens this week?” | Inspect the cost reports by task and model. |

**Issues in one list.** Open issues from GitHub, Linear and Jira on one page of the board. Turn one into a task or a plan with a click. Nothing starts until you approve it. [Issues on the board](plugin/docs/queue/tasks.md#issues-once-a-day)

<details>
<summary>Commands and recovery tools</summary>

Claude Code supports `/ravenseat:queue`, `/ravenseat:board` and `/ravenseat:decide`. The CLI commands below work across clients.

| Goal | Command |
|---|---|
| Summarize recent work | `ravenseat since` |
| Diagnose stalled work | `ravenseat sweep` |
| Resume an interrupted merge | `ravenseat merge <id> --resume` |
| Find the first failing merge from a known passing commit | `ravenseat bisect --cmd "npm test" --good <commit>` |
| Preview the files and later work affected by a revert | `ravenseat undo <id> --dry` |

A confirmed undo creates a local revert commit. [Command reference](plugin/docs/commands.md)

</details>

## Git and pull requests

Ask **“What's going out if I push now?”** to inspect the local changes.

| Push policy | Behaviour |
|---|---|
| `owner` (default) | Wait for your request. |
| `threshold` | Push a batch of ready changes. The default threshold is 10 merged tasks. |
| `per-merge` | Push after each green merge. |

Ravenseat checks for staged changes and conflicts with uncommitted work before merging. Choose squash merges for one commit per task, or prepare a draft pull request on a separate branch. Check whether a push deploys your app before enabling automatic pushes. [Merge and push settings](plugin/docs/queue/configuration.md#merge-and-push)

### Working with a protected main branch?

> Deliver each task as a pull request.

Your team reviews and merges on GitHub as usual. Failed checks, requested changes and conflicts come back as a fix round, ready to start. The task is done when the pull request is merged. [Set it up](plugin/docs/guide.md)

**Working with a colleague?** The new `team` plugin shares one task list through a private Git repo and stops two people from starting work on the same files. [Team guide](plugin/docs/team.md)

## Agent multiplexer: one queue, several machines

Send a task over SSH with the bundled `machines` plugin. One board shows machine availability, load and active tasks. The remote agent can keep working while your laptop sleeps. When you reconnect, Ravenseat brings the commits back to the task branch for local review and merge.

```sh
ravenseat plugins enable machines
ravenseat machines add mac-mini ola@192.168.1.20
ravenseat start BILL-3 --machine mac-mini
```

Replace the example host, user and task ID. When you add a machine, check its SSH fingerprint before approving it. Ravenseat runs a small test task there. Use a dedicated account because the remote agent inherits its permissions.

[Machine setup](plugin/docs/machines.md) · Got a rack in the closet or an old laptop in a drawer? Tell us what you run it on.

## Back up your project state

Keep the queue, plans, decisions and findings in a separate private Git repository or a folder on another drive. Enable **Backup** in **Settings → Git & Push** for backups every six hours while the queue or board is active.

On a new computer, clone your code and restore the queue alongside it. You can restore before running `ravenseat init`. [Backup and restore commands](plugin/docs/queue/commands.md)

<details>
<summary>Preview a backup or restore</summary>

Use `ravenseat backup on <private-repo>` to preview setup, `ravenseat backup status` to check it, or `ravenseat backup restore <private-repo>` to preview recovery. Repeat the setup or restore command with `--yes` to proceed. Restore saves a copy of the current queue before replacing it.

</details>

## Build your own plugins

Plugins can react to failed checks, add CLI commands and board pages, or change how tasks and reviewers are assigned.

Try **“Enable the standup-note plugin for this project.”** Each local merge adds an entry to a daily Markdown log in `.ravenseat/standup/`. It runs without an extra model call.

Browse the [bundled catalog](plugin/docs/queue/plugins.md#the-catalog) for Playwright checks, before-and-after screenshots, worktree setup, issue tracking and notifications. Enable only the plugins you want. `page-shots` saves your pages before and after a UI change, side by side, so you can see what moved.

<details>
<summary>Examples by workflow</summary>

| Workflow | Plugins |
|---|---|
| Browser tests and screenshots | `playwright-check`, `page-shots` |
| Pre-merge checks | `diff-hygiene`, `migration-safety`, `commitlint`, `bundle-size` |
| Worktree setup | `bootstrap-codegen`, `direnv-allow`, `sqlite-test-clone` |
| Questions and answers in chat | `slack`, `discord`, `telegram` |
| Notifications | `ntfy`, `notify-sound` |
| Issue tracking and daily logs | `linear`, `jira`, `standup-note` |
| Rule-based approval of small docs or test changes | `auto-approve-rules` |

The bundled pre-merge checks report findings by default. Enable a supported check with `--block` to stop the merge on failure.

</details>

### Connect a script you already use

Already have an API compatibility checker? Create a plugin for the `before.merge` event.

```sh
ravenseat plugins new api-compat --event before.merge --want "Report breaking API changes"
```

The generated script at `.ravenseat/hooks/api-compat/index.mjs` reads JSON from standard input. Connect your checker and return `{"note":"..."}` to report a finding or `{"block":"..."}` to stop the merge. Set `"required": true` on the plugin entry if a crash or timeout should also block it.

```sh
ravenseat plugins test api-compat
ravenseat plugins enable api-compat
```

Plugins run with your local permissions. Review third-party code before testing or enabling it.

Share your plugin folder on GitHub. Users can install it from the link, inspect the requested permissions and review the diff before updating.

[Plugin events](plugin/docs/queue/plugins.md#watched-events) · [Example scripts](plugin/docs/queue/hooks-examples/) · [Share a plugin](plugin/docs/queue/plugins.md#share-a-plugin-on-github)

## What runs where

Ravenseat runs on your own machine with Node.js, Git and your project's checks. The optional board listens on `127.0.0.1`. There is no telemetry. Your coding clients talk to their own model providers, and GitHub features use your `gh` login.

With the default Claude Code configuration:

- **Stopped:** force pushes, every push from a queue agent, and network calls from queue agents.
- **Waits for you:** pushing your main branch needs your "push" in chat.
- **Asks first:** `git reset --hard`, `git clean`, `git branch -D` and package installs.
- **Just runs:** reading the queue, local queue work, `git add` and `git commit`.

Protection [varies by client](plugin/docs/clients.md), and Codex and Antigravity builders have full machine access. Git worktrees isolate edits but provide no security sandbox. Keep production credentials off the machine.

Developed on Windows, tested on Windows and Linux. Running it on a Mac? Tell us how it goes.

[Client permissions](plugin/docs/clients.md) · [Safeguards](plugin/docs/redteam.md) · [FAQ](plugin/docs/faq.md)

## Documentation

- [Installation and daily use](plugin/docs/guide.md) · [Commands](plugin/docs/commands.md) · [Board tour](plugin/docs/board.md)
- [Codex and Antigravity](plugin/docs/clients.md) · [Tasks on another machine](plugin/docs/machines.md)
- [Plans](plugin/docs/plan-register.md) · [Project catalog](plugin/docs/catalog.md) · [Checks and CI](plugin/docs/queue/checks-and-gates.md)
- [Orchestration](plugin/docs/orchestration.md) · [Custom launchers and automation](plugin/docs/headless.md) · [Architecture](ARCHITECTURE.md)
- [Why I built Ravenseat](plugin/docs/why-i-built-it.md) · [Release history](CHANGELOG.md)

## Development

From a checkout of this repository, run `npm install` to install development dependencies. Use `npm run test:changed` for affected tests and `npm test` for the full suite.

## License

[MIT](LICENSE) · [Third-party notices](NOTICE) · Created by Vegard Cowie Jørgensen.

## Why Ravenseat?

In Norse mythology, Odin sat on his high seat, Hliðskjálf, from which he could see across all the worlds. His two ravens, Huginn and Muninn, Thought and Memory, flew out each day and returned with news of what they had seen.

You sit in the seat. Your agents fly out, do the work and come back with the results.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo/ravenseat-dark.svg">
    <img src="assets/logo/ravenseat-light.svg" alt="Two ravens on a high seat" width="140">
  </picture>
</p>
