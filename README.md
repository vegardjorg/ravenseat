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
- Does every turn get more expensive as your conversation grows?

**Ravenseat is a local-first work queue for coding agents.** Tell your agent what to build, what to leave alone and how to prove it works. Ravenseat keeps the plan and decisions on disk, gives each agent the context its task needs and runs your checks before merging changes locally.

**The conversation is the interface. The board is optional.** Start with one bug. When the work grows, run several agents in parallel, each in its own Git worktree, and come back to the decisions that need you.

Claude Code, Codex and Antigravity can each run the whole queue. You can also mix them. Have Claude coordinate, Codex build and Antigravity review. If your laptop is the bottleneck, send a task to another machine.

**Get started** · [Claude Code](#quick-start) · [Codex](#start-with-only-codex) · [Antigravity](#start-with-only-antigravity)

[Model routing](#model-routing) · [Adversarial review](#automatic-adversarial-review) · [Several machines](#agent-multiplexer-one-queue-several-machines) · [Backups](#take-your-project-to-a-new-computer) · [Token usage](#where-the-tokens-go) · [Plugins](#build-your-own-plugins) · [Try the demo](#try-the-demo)

Free and open source (MIT) · No Ravenseat telemetry · [15+ bundled plugins](plugin/docs/queue/plugins.md#the-catalog) · [Build your own](#hook-in-your-own-code)


https://github.com/user-attachments/assets/6a31e464-74a6-4033-817f-8e0f4a200438



**An agent says a bug is fixed. Would the new test have caught it?**

```text
Task:  Fix streaks that reset when the user changes time zone

1. An agent fixes the bug and adds a test for it.
2. Ravenseat runs your project's own checks on the fix.      passed
3. Ravenseat runs the new test again without the fix.        failed, as it should
4. The fix is merged on your machine. Nothing is pushed.
```

Step 3 is [Red on base](#what-a-green-check-means). Turn it on and Ravenseat runs the new regression test against the old implementation. If the test passes both ways, you know to take a closer look.

## What happened while I was away?

You're adding a free trial to Pebble, the demo habit tracker. You queue the work in the morning and check in after lunch.

> **You**<br>
> What merged this morning? What's waiting on me?
>
> **Agent**<br>
> Eight changes merged locally. Two needed repairs and passed on the next try. The signup page is ready. Billing is waiting for you to choose a trial length.
>
> **You**<br>
> Go with 14 days so people can try two full weekly cycles. Save that decision. Keep existing subscribers on their current terms and leave reminder emails for a later release.

![A trial-length decision with a 14-day recommendation, the reasoning, alternatives and the billing task it unlocks](assets/screenshots/light-06-waiting-on-you.jpg)

Ask **“What's waiting on me?”** and your agent starts with the decision that unlocks the most work. Answer in chat or on the board. Other tasks can keep running while you decide.

[Since you left](plugin/docs/board.md#since-you-left) shows what merged, what recovered on its own and the estimated cost. Ask in chat or run `ravenseat since` for the same records.

## Your context window is temporary. Your project isn't.

Three days and two compactions later, a new agent picks up billing. Here's what it has to work with.

| What you agreed on | Where it goes |
|---|---|
| A trial lasts 14 days so people can try two weekly cycles | A saved decision with the reasoning and the files it applies to |
| Existing subscribers keep their terms | A locked acceptance criterion you can back with a regression test |
| Reminder emails can wait | A separate plan entry for a later release |

That last row keeps the scope clear. A good idea can go on the roadmap without becoming part of the work already underway.

After compaction, Ravenseat brings active tasks, open questions, stop instructions and next steps back into the conversation. In a fresh session, say **“Take over the queue.”**

### A growing project doesn't need a growing prompt

Six months later, Pebble has payments, a mobile app and hundreds of decisions behind it. An agent fixing a button on the signup page doesn't need the history of your database migrations.

| Task | What goes into its brief |
|---|---|
| Fix the signup form | UI conventions, existing form components, validation rules |
| Change trial billing | The 14-day decision, the payment helper, the rules for existing subscribers |

Keep `CLAUDE.md` and `AGENTS.md` short. Put decisions, conventions and reusable code in the [project catalog](plugin/docs/catalog.md), and add a [short checklist](plugin/docs/catalog.md#checklists-for-a-kind-of-work) for work that needs one. Ravenseat picks the excerpts from the task and the files it touches. That happens in code, within a fixed token budget. Builders and reviewers can look up the rest.

Code moves on, and notes go stale. `ravenseat catalog check` warns when an entry points to a file or helper that no longer exists.

### Take your project to a new computer

A fresh clone gives you the code. **Ravenseat can keep the work behind it in a separate private Git repository.** Restore your queue, plans, agent assignments, decisions, findings and follow-ups alongside the clone, even before you initialize the queue.

Turn on **Backup** under **Settings → Git & Push**. While the queue or board is active, Ravenseat backs up changes every six hours. You can also use a folder on another drive.

<details>
<summary>Back up or restore from the terminal</summary>

```sh
ravenseat backup on <private-repo>
ravenseat backup status
ravenseat backup restore <private-repo>
```

`on` and `restore` preview the operation. Repeat the command with `--yes` to proceed. Restore saves a copy of the current queue before replacing it. Ravenseat refuses public repositories and masks recognized secrets in the backup. Keep using Git to save your code.

[Backup and restore commands](plugin/docs/queue/commands.md)

</details>

## Model routing

**Already paying for more than one coding assistant? Give each one a job.** Keep the conversation in your preferred client and choose who builds, investigates, reviews code and checks security. You can change the assignments in chat or on the board.

Try this in Claude Code.

> Send implementation work to Codex. Have Claude review each change and use Antigravity for security reviews.

The **Routing** tab shows the client and model handling each role, which clients are available and which provider receives your code. In **Settings → Models**, choose a model and reasoning effort by task type. You can use a faster model for routine changes, give complex work more time and override either choice for a single task.

**Close to a usage limit?** Set a spare client. When the usual client reaches 90% of its reported quota, the spare can pick up new eligible tasks.

[Client setup](plugin/docs/clients.md) · [Model and effort settings](plugin/docs/queue/configuration.md#limits-and-cost) · [Route reviews and triage](plugin/docs/queue/configuration.md#reviews-and-triage-on-another-client)

## Automatic adversarial review

Suppose the signup page promises a 14-day trial and the billing service starts charging on day seven. Each change can pass its own tests. Who checks the two together?

Turn on **External review** to have one or two agents challenge the combined changes on your base branch. Choose a different provider from the one that built them. Reviewers look for bugs a user would hit, missing connections between features and documentation that contradicts the code.

- **Set a cadence.** Start with a review every 20 commits or choose your own interval.
- **Pick the moments that matter.** Trigger a review at push check, when a plan changes, or when an investigation or a complex D+ task delivers.
- **Act on the findings.** Read a short verdict and one list of findings with file locations and suggested fixes. A separate agent checks the findings against the code before Ravenseat proposes follow-up tasks. By default, you decide which ones enter the queue.

For a second opinion right now, run `ravenseat xreview now --agents codex,antigravity`.

[How external review works](plugin/docs/queue/checks-and-gates.md#external-review-of-the-base-branch)

## Agent multiplexer: one queue, several machines

**Have a spare computer? Put it to work.** Send a task over SSH with the bundled `machines` plugin. The remote agent can keep working while your laptop sleeps. When you reconnect, Ravenseat brings the commits back to the task branch for local review and merge.

Keep one queue and one board. See which machines are online, how busy they are and what each agent is doing.

```sh
ravenseat plugins enable machines
ravenseat machines add mac-mini ola@192.168.1.20
ravenseat start BILL-3 --machine mac-mini
```

When you add a machine, Ravenseat shows its SSH fingerprint for approval and runs a small test task. Your code goes to that machine and the agent has the permissions of its account there. We recommend a dedicated account.

**New in Ravenseat.** We'd love to hear what machines you're using and how they fit into your workflow. [Setup, requirements and test coverage](plugin/docs/machines.md)

## Is it for you?

If you keep explaining the same project to new conversations, Ravenseat is useful with just one agent. Start with the checks you have. Add parallel work, independent reviews or another machine when you need them.

For a one-off script or a quick edit, a regular chat with your coding agent may be all you need.

## Quick start

You'll need Node.js 20+ and a Git repository with at least one commit. Use Git 2.38+ for the full merge safeguards.

Choose one client to lead the queue. Follow the [Claude Code](#1-install-in-your-project), [Codex CLI](#start-with-only-codex) or [Antigravity CLI](#start-with-only-antigravity) instructions, then [queue your first change](#3-queue-one-small-change).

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

### Start with only Codex

Install once per machine. Run these commands in your terminal, outside your project.

```sh
git clone https://github.com/vegardjorg/ravenseat.git
node ravenseat/scripts/install.mjs --user
```

Open a new terminal in your project and run `ravenseat setup --client codex --apply`. This writes the project's queue files and updates your shared Codex configuration. **Review and commit the project files before continuing.**

```sh
ravenseat init
ravenseat open-codex
```

`open-codex` starts a terminal session the queue can wake when work arrives.

The Ravenseat guards run as Codex hooks and are active once you approve them:

1. If Codex shows **Hooks need review** at startup, choose **Review hooks**. Otherwise, open `/hooks`.
2. Check that each Ravenseat command points to `bridge.cjs`.
3. Press `t` on a hook to trust it, or `t` in the list to trust all of them.

Then say **“Take over the queue.”** [Codex setup and permissions](plugin/docs/clients.md#start-with-only-codex)

### Start with only Antigravity

Install Ravenseat with the [same two installation commands as for Codex](#start-with-only-codex). Open a new terminal in your project and run these commands.

```sh
ravenseat setup --client antigravity --apply
ravenseat init
```

**Review and commit the files created by `init`.** Start Antigravity with `agy` in the project and say **“Take over the queue.”** [Antigravity setup](plugin/docs/clients.md#start-with-only-antigravity)

### Try the demo

Say **“Open the board”** and choose **Show demo board** in Settings, or accept the demo offer if it appears. Answer the trial question, move a card and explore the dependency graph. The demo uses fictional data and runs no agents, checks or Git operations. Commands you copy out of it run against your real project.

### 3. Queue one small change

Pick a bug you can reproduce. Here's how you might describe one in the trial project.

> Add one task to the queue. Fix the trial banner showing up for existing paid subscribers. Add a regression test for a paid subscriber and keep the banner visible for an active trial. Leave billing rules and email reminders alone.

### 4. Start the queue

Say **“Start the queue.”** Your agent shows you the proposed work and asks for confirmation. By default, changes merge locally and pushing requires your request.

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
| “We already have a payment helper. Make sure future agents find it.” | Add it to the project catalog for tasks in that part of the code. |
| “When a task touches billing, remind the agent to keep existing subscribers' terms.” | Add a short billing checklist to those tasks. |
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

## When several tasks are ready

Ravenseat starts independent tasks together, taking dependencies, priority, file ownership and available memory into account. In [Full mode](plugin/docs/full-mode.md), use **Focus** to finish one feature first or pause an area of the project.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/dark-01-queue.jpg">
  <img src="assets/screenshots/light-01-queue.jpg" alt="The queue board showing tasks in progress, work awaiting review and completed deliveries">
</picture>

<details>
<summary>See which decision unlocks the most work</summary>

![A dependency graph showing open questions, the tasks they block and the longest chain of work](assets/screenshots/light-03-dependencies.jpg)

</details>

**One stuck task doesn't have to cost you the night.** A failed check can go back to the builder for repair on the same branch, with up to three rounds by default. Ravenseat can park stalled tasks and free their files and capacity for other work. Before a parked task resumes, the queue checks file ownership and the current base branch again.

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

## What a green check means

An instruction like “always run the billing tests” depends on the agent remembering it. Make those tests a **gate** and Ravenseat runs them independently, recording the result against the exact Git commit.

| Question | What you can inspect |
|---|---|
| Which code passed? | The configured check results and the commit SHA they ran against. |
| Could the new test catch the original bug? | Optional **Red on base** runs changed tests with the implementation change removed. A test that still passes deserves a look. |
| Did the agent preserve the active trial experience? | The locked criteria and, in Full mode, an optional gap reviewer's assessment of each one. |
| Would our guard catch the bug if it came back? | `ravenseat guards prove G-<n>` introduces a specific regression in a disposable copy and checks whether the registered guard detects it. |

Red on base warns by default when enabled. Strict mode can stop the merge. Check the failure message to confirm the test failed for the reason you expected.

On the board, **verified** means a check passed, **audited** means only an agent reviewed it, and **unverified** means it merged without either.

### Starting with few tests?

Ask **“What checks are missing in this project?”** For a guided walkthrough in Claude Code, type `/ravenseat:kickstart`. The **Checks** tab maps tests, linters and CI configuration, highlights gaps and lets you queue an investigation before committing to more work. You can add project-specific checks such as database probes as you go.

<details>
<summary>See how Ravenseat suggests improvements</summary>

![The Checks tab showing suggested improvements and options for investigating them](assets/screenshots/light-22-checks-suggestions.jpg)

[Checks guide](plugin/docs/checks.md) · [Red on base](plugin/docs/queue/checks-and-gates.md#red-on-base) · [Guard registry](plugin/docs/checks.md#the-guard-registry-and-repeated-failures)

</details>

## Choose when to push

By default, completed changes merge locally and stay on your machine until you ask for a push. Ask **“What's going out if I push now?”** to check the batch.

| How you work | What to choose |
|---|---|
| You decide when to publish | Keep the default, `owner`. |
| CI is expensive | Use `threshold` to let the orchestrator push a ready batch. The default threshold is 10 merged tasks. |
| You want each merge on the remote | Use `per-merge` for background pushes after green merges. Check whether a push also deploys your app. |
| Your team reviews changes on GitHub | Prepare a draft pull request for a batch on a separate branch. |
| You prefer a linear history | Choose squash merges for one commit per task. |

Ravenseat checks for staged changes and conflicts with your uncommitted work before merging. [Merge and push settings](plugin/docs/queue/configuration.md#merge-and-push) · [Git safeguards](plugin/docs/faq.md#can-ravenseat-break-my-repo-or-lose-my-uncommitted-work)

## Where the tokens go

Across 290,177 turns on the same project and model, **average cost per turn fell 58% in the main conversation and 49% for subagents.**

| Measurement | Sep 25–30 · near 1M | Oct 8–Nov 15 · 300k window |
|---|---:|---:|
| Main conversation · median context | 464k | 183k |
| Main conversation · cost per turn | $0.157 | $0.065 |
| Subagents · median context | 215k | 122k |
| Subagents · cost per turn | $0.109 | $0.056 |

*Claude Code with Opus 5.5, 2026, at API list prices. The later runs combined a smaller context window, longer subagent caching and lower reasoning effort.*

Earlier compaction accounted for much of the drop in the main conversation. You can adjust the window in Claude Code yourself. Ravenseat makes a smaller window practical on long projects by bringing the plan, active work and pending decisions back from disk.

[Full measurements, including 19 days against regular Claude Code at 300k](plugin/docs/costs.md)

- **Compact earlier.** In Claude Code, setup recommends a 300k window and preserves existing values. Subagents normally inherit the window.
- **Load project knowledge selectively.** Each task gets the decisions, conventions and checklists that match it. Catalog excerpts are capped at about 1,500 tokens and checklists at 600.
- **Keep routine work in code.** Local scripts handle task selection, Git operations, configured checks and background waiting.
- **Keep raw logs on disk.** Supported test runs return a short result with the failures and a path to the full log.
- **Measure what remains.** `ravenseat cost` estimates cost per merged change. Use `--reads`, `--context` and `--polls` to investigate repeated reads, expensive output and agents repeatedly checking a running test.

Set a daily budget to pause new starts while active tasks finish.

![The Statistics view showing cost per day, cost per merged task and where the money goes](assets/screenshots/light-38-statistics.jpg)

## Build your own plugins

Already have a script that checks for breaking API changes? Run it before a merge. Want to see a UI change before you accept it? Set up the bundled [`page-shots` plugin](plugin/docs/queue/plugins.md#before-and-after-pictures) to capture the same pages before and after.

Plugins can also react to failed checks, add CLI commands and board pages, or choose how the queue schedules tasks and assigns models and reviewers.

Try **“Enable the standup-note plugin for this project.”** Each local merge adds a line to a daily Markdown file in `.ravenseat/standup/`. Both `standup-note` and `page-shots` run without an extra model call.

**Plugins run with your local permissions and can access credentials.** Review third-party code before testing or enabling it. A plugin test can send a real message.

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

Generate a working event handler for that API check.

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

## What runs where

Ravenseat runs Node.js scripts, Git and your configured checks locally. The optional board listens on `127.0.0.1`. **Ravenseat collects no telemetry.**

- Each coding client uses its own model service. Check **Routing** to see which providers receive your code.
- GitHub features use your own `gh` login. Queue backups go to the repository or folder you choose.
- Remote tasks copy code to the machine you select. Optional cloud tasks send task text to your configured Anthropic trigger. Plugins can contact the services you connect.

**What Ravenseat stops, and what it asks about**

- **Stopped:** force pushes, every push from a queue agent, and network calls from queue agents.
- **Waits for you:** pushing your main branch needs your "push" in chat.
- **Asks first:** `git reset --hard`, `git clean`, `git branch -D` and package installs.
- **Just runs:** reading the queue, local queue work, `git add` and `git commit`.

**Worktrees separate changes but provide no security sandbox.** Agents and test commands can run with your local permissions. Keep production credentials off the machine. Review the repository and its commands before starting the queue.

Hooks can block recognized pushes and writes to protected files. They can't inspect every effect of a script. On Claude Code 2.1.295 or newer, the push, read and write guards block the call if the guard process crashes or times out. See [client coverage and permissions](plugin/docs/clients.md) for Codex and Antigravity.

Public since October 2026. Developed on Windows and tested on Windows and Linux. Feedback from macOS users is welcome.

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
