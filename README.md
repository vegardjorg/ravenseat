<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo/ravenseat-dark.svg">
    <img src="assets/logo/ravenseat-light.svg" alt="Two ravens on a high seat" width="110">
  </picture>
</p>

<h1 align="center">Ravenseat</h1>
<p align="center"><a href="https://github.com/vegardjorg/ravenseat/actions/workflows/ci.yml"><img src="https://github.com/vegardjorg/ravenseat/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI: tests on Linux and Windows"></a></p>
<p align="center"><strong>Good old software engineering for Claude Code, Codex and Antigravity.</strong></p>

- Does your agent forget what you agreed on after context compaction?
- Does it sometimes overlook rules in `CLAUDE.md`, `AGENTS.md`, skills or memory?
- Does your project drift away from the plan, one small change at a time?
- Does your usage allowance disappear during long coding sessions?

**Ravenseat is a local-first work queue that keeps track of your project, coordinates parallel agents and verifies their work.** Your plans, tasks and decisions live in project files, so a new conversation can pick up where the last one ended.

**Claude Code, Codex and Antigravity can each run the whole queue alone, from the first task to the merge.** If you have more than one, they can share the work: one builds, and a different model reviews. Start with [Claude Code](#quick-start), [only Codex](#start-with-only-codex) or [only Antigravity](#start-with-only-antigravity).

**The conversation is the interface. The board is optional.** Tell your agent what to build, what to leave alone and when to ask you. Start with one bug fix or manage a whole project from the same chat.

Under the hood, agents work in separate Git worktrees. Ravenseat runs your checks on each delivery, sends failures back for repair and merges passing changes locally once the required approvals are in place.

[Quick start](#quick-start) · [Try the demo](#try-the-demo) · [Plain English examples](#manage-the-project-in-plain-english) · [Plugins](#build-your-own-plugins) · [Several machines](#agent-multiplexer-one-queue-several-machines) · [Verification](#what-a-green-check-means) · [Token usage](#where-the-tokens-go) · [Architecture](ARCHITECTURE.md)

Free and open source (MIT) · No Ravenseat telemetry · [15+ bundled plugins](plugin/docs/queue/plugins.md#the-catalog) · [Build your own](#hook-in-your-own-code)

https://github.com/user-attachments/assets/66301953-d1b1-4ab8-a82e-42ee5a101195

**An agent says a bug is fixed. Is it?** *The task is made up.*

```text
Task:  Fix streaks that reset when the user changes time zone

1. An agent fixes the bug and adds a test for it.
2. Ravenseat runs your project's own checks on the fix.      passed
3. Ravenseat runs the new test again without the fix.        failed, as it should
4. The fix is merged on your machine. Nothing is pushed.
```

Step 3 shows that the test really catches the bug. A test that passes with and without the fix proves nothing. Ravenseat calls this check [Red on base](#what-a-green-check-means), and you can turn it on for your project.

## What happened while I was away?

Suppose you're building a habit tracker app and want its new users to try it before they pay. You queue the work in the morning and come back after lunch.

> **You**  
> What merged this morning? What's waiting on me?
>
> **Your agent**  
> Eight changes merged locally. Two needed repairs and passed on the next try. The signup page is ready. Billing is waiting for you to choose a trial length.
>
> **You**  
> Go with 14 days so people can try two full weekly cycles. Save that decision. Keep existing subscribers on their current terms and leave reminder emails for a later release.

*Illustrative conversation. The screenshot shows Pebble, the demo project.*

![A trial-length decision with a 14-day recommendation, the reasoning, alternatives and the billing task it unlocks](assets/screenshots/light-06-waiting-on-you.jpg)

Ask **“What's waiting on me?”** and your agent walks you through the decisions in order of how much work they unblock. You can also answer on the board. The orchestrator picks up those answers the next time it runs. While the queue is running, other eligible work can continue.

The board's [Since you left](plugin/docs/board.md#since-you-left) view and `ravenseat since` use the same local records. Both show estimated spend and work that recovered without your help.

## Your context window is temporary. Your project isn't.

Three days and two compactions later, a new agent picks up the billing work. How much of that conversation do you want to reconstruct?

| What you agreed on | Where it goes |
|---|---|
| Habit streaks follow the user's own time zone | A design decision you can save with its reasoning and the files it applies to |
| The habit tracker's existing subscribers keep their terms | An acceptance criterion locked when the task starts, which you can back with a regression test |
| Its reminder emails can wait | A separate plan entry you can revisit later |

That last row keeps the scope of the billing task clear. You can put a good idea on the roadmap without adding it to the work already underway.

After compaction, Ravenseat brings active work, open questions, stop instructions and the next steps back into the conversation. In a fresh session, say **“Take over the queue”** to pick up the project again.

The [project catalog](plugin/docs/catalog.md#the-excerpt-in-the-mission-and-the-review-package) gives agents and reviewers a selection of relevant decisions, conventions and reusable code. Record the choices you want to keep. Details left only in chat can still disappear.

**Keep a copy of the queue off your computer.** `ravenseat backup on <private repo>` copies the queue, the plans and the missions there every 6 hours when something changed, while a session or the board is open. On a new computer, `ravenseat backup restore <private repo>` brings them back. Both show what they will do first and wait for `--yes`. Setup offers it, and it is off until you turn it on. A public repo is refused, and keys it recognizes are masked in the copy.

## Is it for you?

Ravenseat is useful as soon as a project spans several conversations, even with one agent. Start with the checks you already have, improve them over time and run independent tasks in parallel when you're ready.

For a quick script, an isolated idea or one small edit, a regular conversation with your coding agent may be all you need.

## Quick start

You need a Git repository with at least one commit, Node.js 20+ and Git 2.38+ for the full merge safeguards. Tested on Windows and Linux. macOS is untested.

Steps 1 and 2 are for Claude Code. No Claude Code? Start with [only Codex](#start-with-only-codex) or [only Antigravity](#start-with-only-antigravity). Both are new and have been tried in small projects on Windows.

### 1. Install in your project

Open Claude Code in your project and paste the block below **as a message**.

Prefer a terminal? Run just the four `claude plugin` commands from your project directory.

```text
Install Ravenseat for this project. Run these commands in order from the project directory.

claude plugin marketplace add https://raw.githubusercontent.com/vegardjorg/ravenseat/main/.claude-plugin/marketplace.json --scope project
claude plugin install ravenseat@ravenseat --scope project
claude plugin marketplace update ravenseat
claude plugin update ravenseat@ravenseat --scope project
```

Restart Claude Code or open a new desktop session. Check the installation with `claude plugin list`. Already installed? The last two commands update it. See [installation options](plugin/docs/guide.md#which-scope) for a personal install in a shared repository.

### 2. Set up the queue

Type `/ravenseat:setup` yourself in Claude Code. Review the checks it found and choose the setup you want. The recommended setup starts in Lite mode, allows up to three concurrent tasks and makes a local setup commit. From here, you can handle everyday work in conversation.

<details>
<summary>What changes in my repository?</summary>

- Project installation updates `.claude/settings.json`. Teammates can see the plugin recommendation if you commit that file.
- Setup creates `queue.config.json`, `CLAUDE.queue.md` and project guides under `docs/queue/`. It adds ignore rules for local state and worktrees.
- Shared setup adds a reference in `CLAUDE.md` and offers project settings. The Local option uses `CLAUDE.local.md` and `.claude/settings.local.json` for those changes. The queue configuration and guides are still project files.
- Queue data lives in `scripts/.queue/` by default. Setup checks the queue by adding and cancelling a sample task. It commits the setup files locally and leaves pushing to you.

You can ask Claude to run `ravenseat setup --dry` for a preview. The plugin makes the `ravenseat` command available inside Claude Code's Bash tool.

**Uninstalling a project-scoped installation.** Run `claude plugin uninstall ravenseat@ravenseat --scope project` from the project directory. Keep any plans, queue history, catalog entries and custom settings you need. If you also want to remove the project setup, review the setup commit and remove only the files, references and ignore rules Ravenseat added. Without `queue.config.json` the hooks are inactive.

</details>

### Try the demo

Say **“Open the board”** and choose **Show demo board** in Settings, or accept the demo offer if it appears. Answer the trial question, move a card and explore the dependency graph. The demo uses fictional data and runs no agents, checks or Git operations. Commands you copy out of it run against your real project.

### 3. Queue one small change

Pick a bug you can reproduce. Here's how you might describe one in the trial project.

> Add one task to the queue. Fix the trial banner showing up for existing paid subscribers. Add a regression test for a paid subscriber and keep the banner visible for an active trial. Leave billing rules and email reminders alone.

### 4. Start the queue

Say **“Start the queue.”** Your agent shows you the proposed work and asks for confirmation. By default, changes merge locally and pushing requires your request.

### Start with only Codex

Run these in your own terminal, not inside Codex. Install once per machine:

```sh
git clone https://github.com/vegardjorg/ravenseat.git
node ravenseat/scripts/install.mjs --user
```

Then open a new terminal in your project. Commit the files that setup adds before you run `init`.

```sh
ravenseat setup --client codex --apply
ravenseat init
ravenseat open-codex
```

In Codex, approve the Ravenseat hooks with `/hooks`, say **“Take over the queue”** and go on with [step 3](#3-queue-one-small-change). Until you approve them, no hook guards the session. [Codex guide](plugin/docs/clients.md#start-with-only-codex)

### Start with only Antigravity

Install with the same two commands as for Codex. Then open a new terminal in your project and run the commands below. Commit what `init` changed before you start `agy`; git ignores the files that `setup` adds.

```sh
ravenseat setup --client antigravity --apply
ravenseat init
agy
```

Say **“Take over the queue”** and go on with [step 3](#3-queue-one-small-change). Tried with the `agy` program, not yet in the Antigravity window. [Antigravity guide](plugin/docs/clients.md#start-with-only-antigravity)

### Choose who builds and who reviews

All of this is optional. With one client, it builds and reviews by itself. If you have more than one, another can build or review, so a different model checks the work. For example, `ravenseat route review codex` sends the reviews of each task to Codex.

**Want a second opinion on finished work?** An external review reads the new commits on your base branch with fresh eyes and gives you a short verdict and one list of findings. A model from another company than the builder's is recommended, since different models miss different things. Run one with `ravenseat xreview now --agents antigravity`, or have it run after every few commits. Each finding is checked against the code before it is offered as a task, and you choose what goes in.

With another client, the code goes to the company behind it, and a builder has full access to your machine. Not every mix has been tried yet. [What each client can do](plugin/docs/clients.md) · [Choose a reviewer](plugin/docs/queue/configuration.md#reviews-and-triage-on-another-client)

## Manage the project in plain English

> I use Ravenseat to build Ravenseat. I've typed the command to open the board fewer than ten times. That's about it. For almost everything else, I just talk to Claude.
>
> **Vegard Cowie Jørgensen**, creator of Ravenseat

| What you say | What your agent can do |
|---|---|
| “Break this feature into tasks and show me the plan before starting.” | Map out the tasks and show which ones depend on others. |
| “Investigate the billing bug. Leave the code alone.” | Prepare a read-only investigation. |
| “Work on billing first. Leave the redesign for later.” | Adjust priorities or set a focus in Full mode. |
| “Run at most two tasks at a time.” | Set the concurrency limit. |
| “Stop starting new tasks. Let the running ones finish.” | Drain the queue. |
| “Remember why we store dates in UTC.” | Propose a design decision for the project catalog. |
| “What changed while I was away?” | Summarize deliveries, repairs and open decisions. |
| “Where did we spend the most tokens this week?” | Inspect the cost reports by task and model. |

<details>
<summary>Prefer explicit commands?</summary>

| What you want | Command |
|---|---|
| Start or take over the queue | `/ravenseat:queue` |
| Open the board | `/ravenseat:board` |
| Go through pending decisions | `/ravenseat:decide` |
| Summarize recent work | `ravenseat since` |
| Inspect cost by task | `ravenseat cost` |

The `/ravenseat:` commands are for Claude Code. In Codex and Antigravity, say it in plain words. The `ravenseat` commands are the same in all three.

[Full command reference](plugin/docs/commands.md)

</details>

## What a green check means

An instruction such as “always run the billing tests” depends on the agent following it. Configure that test command as a **gate** and Ravenseat runs it independently, recording the result against the delivered Git commit.

For the trial banner fix, you can ask four different questions.

| Question | What you can inspect |
|---|---|
| Which code passed? | The configured check results and the commit SHA they ran against. |
| Could the new test catch the original bug? | Optional **Red on base** runs changed tests with the implementation change removed. A test that still passes deserves a look. |
| Did the agent preserve the active trial experience? | The locked criteria and, in Full mode, an optional gap reviewer's assessment of each one. |
| Would our guard catch the bug if it came back? | `ravenseat guards prove G-<n>` introduces a specific regression in a disposable copy and checks whether the registered guard detects it. |

Red on base warns by default when enabled. Strict mode can stop a fix from merging. A test can fail on old code for unrelated reasons, so inspect the failure.

The board distinguishes a passed check (**verified**), an agent review alone (**audited**) and a merge with neither (**unverified**). A passing command only tells you what that command checked.

### Starting with few tests?

Ask **“What checks are missing in this project?”** For a guided walkthrough in Claude Code, type `/ravenseat:kickstart`. The **Checks** tab maps tests, linters and CI configuration, highlights gaps and lets you queue an investigation before committing to more work. You can add project-specific checks such as database probes as you go.

<details>
<summary>See how Ravenseat suggests improvements</summary>

![The Checks tab showing suggested improvements and options for investigating them](assets/screenshots/light-22-checks-suggestions.jpg)

[Checks guide](plugin/docs/checks.md) · [Red on base](plugin/docs/queue/checks-and-gates.md#red-on-base) · [Guard registry](plugin/docs/checks.md#the-guard-registry-and-repeated-failures)

</details>

## Where the tokens go

Across 290,177 turns on the same project and model, **average cost per turn fell 58% in the main conversation and 49% for subagents.**

| Measurement | Sep 25–30 · near 1M | Oct 8–Nov 15 · 300k window |
|---|---:|---:|
| Main conversation · median context | 464k | 183k |
| Main conversation · cost per turn | $0.157 | $0.065 |
| Subagents · median context | 215k | 122k |
| Subagents · cost per turn | $0.109 | $0.056 |

*Claude Code with Opus 5.5 in 2026, priced at API list rates. Counting all models used, cost per commit fell by about half over the same change. Cost per inserted line did not fall in every period.*

The earlier runs used Claude Code's former default near 1M. The later runs used a 300k window, longer subagent caching and lower model effort, in the main conversation as well. Recent 1M models typically default to about 400k.

Earlier compaction accounted for much of the drop in the main conversation. You can set a smaller window directly in Claude Code. Ravenseat makes that practical on long projects by restoring the current plan, active work and pending decisions from disk.

[Full measurements, including 19 days against regular Claude Code at 300k](plugin/docs/costs.md)

- **Compact earlier.** In Claude Code, setup recommends a 300k window and preserves existing values. Subagents normally inherit the window.
- **Keep routine work in code.** Local scripts handle task selection, Git operations, configured checks and background waiting.
- **Keep raw logs on disk.** Supported test runs return a short result with the failures and a path to the full log.
- **Measure what remains.** `ravenseat cost` estimates cost per merged change. Use `--reads`, `--context` and `--polls` to investigate repeated reads, expensive output and agents repeatedly checking a running test.

An optional daily budget stops new starts. Running work can still incur costs.

![The Statistics view showing cost per day, cost per merged task and where the money goes](assets/screenshots/light-38-statistics.jpg)

## Build your own plugins

Hook your own scripts into the queue. Plugins can react to failed checks, watch review findings, add CLI commands and put their own panels or pages on the board. You can also choose a plugin to control scheduling, concurrency, model selection or reviewer assignments.

**Plugins run with your local permissions and can access environment variables and credentials.** Review third-party code before testing or enabling it. A plugin test runs the script and can send a real message.

Want to see the trial banner before and after a UI change? Configure [`page-shots`](plugin/docs/queue/plugins.md#before-and-after-pictures) with the pages to capture and the command that starts your app. For a daily changelog, try `standup-note`. Both run without an extra model call.

Ask your agent to **“Enable the standup-note plugin for this project.”** It can run `ravenseat plugins enable standup-note` for you. Each subsequent local merge adds a line to a daily Markdown file in `.ravenseat/standup/`.

![The Plugins tab showing installed plugins, adding one from a link and creating your own](assets/screenshots/light-36-plugins.jpg)

<details>
<summary>Examples from the plugin catalog · off until you enable them</summary>

The [catalog](plugin/docs/queue/plugins.md#the-catalog) lists every bundled plugin, also those for Linear, Jira, Slack, Discord, ntfy and Telegram that are not in this table.

| What you want to do | Plugins |
|---|---|
| Run your Playwright tests and capture before-and-after screenshots | `playwright-check`, `page-shots` |
| Flag debug code, destructive migrations, commit message violations and bundle growth | `diff-hygiene`, `migration-safety`, `commitlint`, `bundle-size` |
| Generate code, load a direnv environment or copy a SQLite test database into each new worktree | `bootstrap-codegen`, `direnv-allow`, `sqlite-test-clone` |
| Get a Slack, Discord, ntfy or local sound notification when the queue needs you | `slack-queue-idle`, `notify-discord`, `ntfy-owner-needed`, `notify-sound` |
| Link tasks to issues and update them on merge | `linear-sync`, `jira-sync` |
| Write a daily merge log | `standup-note` |
| Approve small docs-only or tests-only changes under explicit rules and permission | `auto-approve-rules` |

The five pre-merge checks report findings by default. Enable a check with `--block` to stop a merge on a reported failure. See the [catalog](plugin/docs/queue/plugins.md#the-catalog) for prerequisites, environment variables and events, or [read the scripts](plugin/docs/queue/hooks-examples/).

</details>

### Hook in your own code

Already have a script that checks whether an API change would break existing clients? Have it report breaking changes before a merge. Start with a working event handler.

```sh
ravenseat plugins new api-compat --event before.merge --want "Run our API compatibility check and report breaking changes"
```

The generated script receives JSON on standard input and returns a sample note. Connect your checker in `.ravenseat/hooks/api-compat/index.mjs` or give your agent the instructions printed by `new`.

When the checker finds a breaking change, return a `note` to warn and continue or a `block` to stop the merge. Test the result with a sample event, then turn it on.

```sh
ravenseat plugins test api-compat
ravenseat plugins enable api-compat
```

Share the folder in a public GitHub repository. Others can install it from the link, inspect the commit and requested permissions, and review the diff before updating.

[Write a plugin](plugin/docs/queue/plugins.md#make-a-plugin) · [Events](plugin/docs/queue/plugins.md#watched-events) · [Share on GitHub](plugin/docs/queue/plugins.md#share-a-plugin-on-github)

## When several tasks are ready

Each coding task gets a branch and a Git worktree. The queue considers dependencies, priority, file ownership and available memory before starting work. In [Full mode](plugin/docs/full-mode.md), use **Focus** to prioritize a feature or pause an area of the project.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/dark-01-queue.jpg">
  <img src="assets/screenshots/light-01-queue.jpg" alt="The queue board showing tasks in progress, work awaiting review and completed deliveries">
</picture>

<details>
<summary>See which decision unlocks the most work</summary>

![A dependency graph showing open questions, the tasks they block and the longest chain of work](assets/screenshots/light-03-dependencies.jpg)

</details>

If a check fails, the agent can submit a repair on the same branch. The default allows up to three repair rounds. If work stalls, the queue can park eligible tasks and release their files and capacity. Returning tasks check file ownership and the current base branch before continuing. Conflicts can still need a decision.

| What you ask | What Ravenseat can do |
|---|---|
| “Why isn't the queue moving?” | Identify stuck work and dependency problems. |
| “The merge for BILL-3 was interrupted. Can you resume it?” | Resume the interrupted merge. |
| “This test passed yesterday. Which merge broke it?” | Use a reproducible test and a known passing commit to locate the first failing merge. |
| “What would happen if we reverted BILL-3?” | Preview affected files and later work. A confirmed undo creates a local revert commit. |

<details>
<summary>Recovery commands for these examples</summary>

- Diagnose a stalled queue with `ravenseat sweep`.
- Resume an interrupted merge with `ravenseat merge BILL-3 --resume`.
- Find a regression with `ravenseat bisect --cmd "npm test" --good <commit>`, where `<commit>` is one where the test passed.
- Preview a revert with `ravenseat undo BILL-3 --dry`.

</details>

## Agent multiplexer: one queue, several machines

Run coding agents on your other Mac and Linux machines over SSH, all from one queue. The bundled `machines` plugin sends a task to a machine you own, follows it there and brings the commits home. The queue, the board and the merge stay on this computer, and the task goes on when this computer sleeps. The plugin is new: so far it has been tried against a Linux container, not a real second machine.

```sh
ravenseat plugins enable machines
ravenseat machines add mac-mini ola@192.168.1.20
ravenseat start BILL-3 --machine mac-mini
```

On the board you see which machines are online, what each one works on and how loaded it is. Open a machine to see its latest steps and runs.

`add` first shows the machine's fingerprint for you to approve, then runs a small test task. Your code is copied to that machine, and the agent has full access to its account there, so a separate user account is recommended. [Set up a machine](plugin/docs/machines.md)

## What runs where

Ravenseat runs Node.js scripts, Git and your configured checks locally. The optional board listens on `127.0.0.1`. Ravenseat collects no telemetry. Each coding client still uses its own model service.

GitHub features use your own `gh` login. The queue backup goes only to the repo or folder you choose. Optional cloud tasks send task text to the Anthropic trigger you configure. Plugins can send data to the external services they connect to.

**Worktrees separate changes but provide no security sandbox.** Agents and test commands run with your local permissions. Hooks can block recognized push commands and writes to protected files, but they cannot inspect every effect of a script. The push, read and write guards block the call if the guard process crashes or times out (Claude Code 2.1.295 or newer). Codex and Antigravity use the same guards through their own hooks, with [a few limits](plugin/docs/clients.md). Keep production credentials off the machine, and review the repository and its commands before running the queue.

Public since October 2026. Developed on Windows and tested on Windows and Linux. You remain responsible for the requirements, the architecture and what you ship.

[Safeguards and limits](plugin/docs/redteam.md) · [Frequently asked questions](plugin/docs/faq.md)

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
