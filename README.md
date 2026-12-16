



<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo/ravenseat-dark.svg">
    <img src="assets/logo/ravenseat-light.svg" alt="Ravenseat: two ravens on a high seat" width="110">
  </picture>
</p>

<h1 align="center">Ravenseat</h1>
<p align="center"><a href="https://github.com/vegardjorg/ravenseat/actions/workflows/ci.yml"><img src="https://github.com/vegardjorg/ravenseat/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI: tests on Linux and Windows"></a></p>
<p align="center"><b>Engineering discipline for Claude Code agents. Evidence over trust.</b></p>
<p align="center">Run your whole project from one conversation. Every task gets a fresh agent, and nothing is merged until its checks pass.</p>
<p align="center">Plan the work once. Agents build eligible tasks in parallel, Ravenseat checks each delivered commit and merges passing work locally, and you make the decisions that matter. Come back to a summary of what merged, what got stuck, what waits on you and what it cost.</p>

- **Parallel development.** Each task runs in its own Git worktree, started by dependencies and priority, with fewer
  new starts when free memory runs low.
- **Independent verification.** Your checks run on the exact delivered commit, acceptance criteria are locked when a
  task starts, and optional reviewers check the delivery.
- **Persistent project knowledge.** Plans, tasks, decisions and design choices live in files and survive compaction,
  restarts and new sessions.
- **Recovery.** Fix rounds for red checks, merges that resume after an interruption, a bisect that names the task
  behind a regression, and undo for one merged task.
- **Visibility.** An optional local board for progress, checks, decisions and cost.

<p align="center"><sub>Open source · Local-first · No telemetry · Runs inside Claude Code</sub></p>
<p align="center"><a href="#quick-start">Quick start</a> · <a href="plugin/docs/board.md#demo-mode">Explore the demo</a> · <a href="#how-do-you-know-the-agents-got-it-right">How verification works</a></p>

https://github.com/user-attachments/assets/66301953-d1b1-4ab8-a82e-42ee5a101195

**One delivery, checked.** *Illustration: the task is made up; the Red on base line uses the wording Ravenseat prints.*

```text
T-014  Fix expired session handling   (delivered by an agent, commit 3f9c2a1)
  quick gate on 3f9c2a1   green
  Red on base T-014: 1 of 1 new or changed test file(s) fail without the change and pass with it.
  merged locally; nothing pushed
```

The agent wrote a fix and a regression test. Ravenseat ran your checks on that commit, then ran the new test once more
with the fix taken away, where it failed. So the test shows the bug, and the fix makes it pass. Had it passed without
the fix too, the delivery would carry a warning before the merge ([how](#how-do-you-know-the-agents-got-it-right)).

## Your project shouldn't depend on you babysitting agents

Claude Code can build a feature in one conversation. But a project spanning days or weeks is a different problem.

Tasks depend on other tasks. Agents need to work without overwriting each other. Tests fail. Fixes introduce
regressions. Conversations grow, compact, or end. Someone has to remember the plan, coordinate the work, verify the
results, and decide what happens next.

Without orchestration, **that someone is you.**

Ravenseat takes over that role: it keeps the plan, picks what runs next, and sends failed checks back for a fix round
before anything is merged.

<p align="center"><b>Stop managing agents. Start managing decisions.</b></p>

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="assets/infographics/workflow-shift-dark.webp"><img src="assets/infographics/workflow-shift.webp" width="640" alt="Two panels. Left, the traditional agent workflow: a loop of prompt, monitor, fix and repeat, where the developer is the workflow. Right, with Ravenseat: the developer sets objectives, Ravenseat orchestrates the queue, agents, checks and recovery, and work moves through build, verify, and fix or merge, with a fix round for a failed check, local merges for verified work and no push until the developer says so. Exceptions and consequential decisions return to the developer."></picture></p>

## What changes?

| Without orchestration | With Ravenseat |
|---|---|
| You carry the plan from chat to chat | Plans, tasks, dependencies and decisions are [plain files](#why-the-architecture-matters) in your repo; the chat can compact or restart |
| You pick what runs next | The queue starts eligible tasks by dependencies and priority, with optional focus areas |
| Agents share one checkout | Each task runs in [its own Git worktree and branch](#why-the-architecture-matters); merges go one at a time |
| You trust the agent's "tests passed" | Ravenseat [runs your checks](#guarantees-and-limits) on the delivered commit, and only that record opens a merge |
| You chase every red run | A failed check starts a fix round; still blocked, it becomes one decision |
| Gaps in your checks go unnoticed | The [Checks system](#improving-your-projects-checks) suggests improvements and investigations |
| Rules in `CLAUDE.md` rely on model compliance | Hooks and the CLI block recognized pushes and control-file writes from queue agents, and the orchestrator writes the check record ([limits](#guarantees-and-limits)) |
| Small things interrupt you, big ones pass silently | [Decisions](#what-needs-your-attention) are collected, ranked by what they unblock, and come with a recommendation |
| The bill arrives at the end of the week | [`ravenseat cost`](#what-about-cost) per task, and an optional daily budget stops new starts |

Ravenseat doesn't replace Claude Code. It provides the persistent coordination layer around it.

## Quick start

**Requirements:** Node.js 20+, Git 2.38+ (older Git works, but without the trial merge and the conflict prediction,
so a conflicting merge can stop half done in your checkout), and Windows or Linux. macOS has not been tested yet. If
you try it, reports of what works and what doesn't are welcome.

**1. Install** it in your project (project scope, the recommended default: each project keeps its own version, and a
project without a queue loads nothing). Open Claude Code in your project (the desktop app or a terminal) and paste
this:

> Install the Ravenseat plugin for this project: in this project's folder, run
> `claude plugin marketplace add https://raw.githubusercontent.com/vegardjorg/ravenseat/main/.claude-plugin/marketplace.json --scope project` and then
> `claude plugin install ravenseat@ravenseat --scope project`, then `claude plugin marketplace update ravenseat` and
> `claude plugin update ravenseat@ravenseat --scope project`.

Claude shows you the commands and asks before it runs them. You never need to open a terminal yourself. To run the
same four commands in a terminal, or with `/plugin` inside Claude Code, see [Install](plugin/docs/guide.md#install)
in the guide.

What the commands do: the first tells Claude Code where Ravenseat lives (this GitHub repository) and writes that into
the project's `.claude/settings.json`, so a teammate who clones the repo is offered it too; the second installs it for
this project, and the last two fetch the newest copy and update to it. Commit `.claude/settings.json`. Restart Claude
Code if it was open. In the desktop app, start a new session (or restart the app) after install or update; a running
session keeps the old skills and agents. `claude plugin list` shows `ravenseat` when it worked. Had it installed
before? `install` keeps the old version, so run the two update commands. Other scopes (every project, or only for
yourself in a shared repo): [Which scope?](plugin/docs/guide.md#which-scope)

**2. Set up your project.** Type `/ravenseat:setup` yourself; Claude cannot start the setup skill for you. The guided setup fills in your project's
checks with you and asks before changing settings. Not sure yet? *"Run ravenseat doctor."* reports what it finds
without making changes.

**Try the demo board.** Want to look around before any agent runs? After setup, open the board with
`/ravenseat:board`. A project that has never had a task offers a demo: Pebble, a made-up habit tracker with work in
every column, questions to answer and a few days of history (later, **Show demo board** at the bottom of Settings opens
it). You can answer questions, approve, move cards and change the focus. Agents, git, checks, merge and push are off
in the demo, and it reads and writes only its own folder, never your queue. Commands you copy from it run on your real
queue. [Demo mode](plugin/docs/board.md#demo-mode)

**3. Add work.** *"Add to the queue: fix the login bug and add a regression test."* For larger features, describe the
objective and ask Claude to break it into tasks with dependencies.

**4. Start execution.** *"Start the queue."* or `/ravenseat:queue`. It reports and asks before starting, dispatches
eligible tasks, runs the configured checks, and merges passing work locally.

**5. Return to the decisions.** *"What's waiting on me?"* or `/ravenseat:decide`.

**Nothing is pushed until you explicitly ask for a push** (the default; a push threshold can be turned on).

Natural language works throughout. Commands are available when you want more explicit control.
[All commands](plugin/docs/commands.md) · [Full setup and usage guide](plugin/docs/guide.md)

### What setup changes

- `.claude/settings.json`: the recommended settings, after you approve them. One sets automatic compaction at 300k
  for every Claude Code session in the project. Existing values are preserved.
- `queue.config.json` and `CLAUDE.queue.md`.
- `docs/queue/`: the mission template, the project catalog and a copy of the Ravenseat docs.
- `scripts/.queue/`: tasks, queue state and the plan register.
- `.gitignore`: lines for the queue data, the agents' worktrees, personal settings and `.env` files.
- An `@CLAUDE.queue.md` reference in `CLAUDE.md`, if you approve it.

Running tasks create separate branches and worktrees, removed after a successful merge.

To uninstall, run `claude plugin uninstall ravenseat@ravenseat`, then remove the project files, the `.gitignore` lines
and the settings above, including the `@CLAUDE.queue.md` reference. The hooks remain inactive in projects without
`queue.config.json`.

## How it works

1. **Define the work.** Tasks, optionally with dependencies, completion criteria and priorities.
2. **Dispatch agents.** Eligible tasks start in parallel, each with a focused brief in its own worktree.
3. **Build and commit.** Each agent commits on its own branch. Detailed reports are written to files rather than
   filling the main conversation.
4. **Verify independently.** Ravenseat runs your configured checks against the exact delivered commit.
5. **Recover or merge.** Passing work is merged locally. Failing work gets a fix round on the same branch and another
   check run, up to three rounds by default.
6. **Park blockers, keep working.** A task that needs your judgment waits with its dependents; other eligible work
   continues. The queue waits only when nothing else can run.

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="assets/infographics/ravenseat-workflow-dark.webp"><img src="assets/infographics/ravenseat-workflow.webp" width="900" alt="From queue to push: the owner and the board feed the queue, the orchestrator picks and starts tasks, tracks run in parallel in their own worktrees by risk (checks, receive, review, fix rounds on the same branch), then merge, quick checks on main, full checks and a batch push when the owner says so"></picture></p>

The plan and execution state live outside the conversation. A compaction, restart, or new Claude Code session doesn't
require you to reconstruct the project from memory. [How the orchestration loop works](plugin/docs/orchestration.md#the-loop).

## What it feels like to use

You don't learn a new interface: you talk to Claude Code. Add work, start the queue, get on with something else.
Later, from your computer or through Claude Code's Remote Control on your phone:

> **You:** What happened while I was away?
>
> **Claude:** 6 tasks merged with passing checks. One task is blocked after its fix rounds. There are 3 decisions
> waiting for you. Independent work is continuing. Nothing has been pushed.
>
> **You:** What's the most important decision?
>
> **Claude:** The CSV export format is blocking two downstream tasks. I recommend option B because it preserves the
> existing API contract. Here are the tradeoffs.

You decide. Ravenseat continues.

*Illustrative conversation. Exact responses depend on the project, configuration, and work being performed.*

### What happens while you're away?

Leave Claude Code running and step away: Ravenseat can keep dispatching, checking, fixing and merging eligible tasks
for hours. When no work is eligible, it waits without consuming tokens. Local execution requires an awake machine.

When you are back, `ravenseat since` prints what happened since you last looked (or the last 24 hours or 7 days):
Done, Stuck, Waiting on you and Spend, one line each, then the latest events with failures marked. What waits on you is
grouped, for example decisions to make before a build and work held for release. The board shows the same numbers in
the **Since you left** band on Decisions. [Since you left](plugin/docs/board.md#since-you-left)

Keep three words apart. **Merged** means merged into your local base branch. **Pushed** happens only when you ask
(commits waiting for a push can show as a held push under "Before release"). **Deployed** is not a Ravenseat step at
all: it has no deploy of its own, and if you list your deploy commands in `deployCommands`, the push guard asks you
before any of them runs.

## What needs your attention?

<p align="center"><img src="assets/screenshots/light-06-waiting-on-you.jpg" alt="Owner questions with recommendations and an Answer button" width="800"></p>

Decisions collect what Ravenseat cannot or should not resolve on its own: unclear product requirements; architecture
and hard-to-reverse choices (the data model, a public API or file format, a new dependency, deleting data); security or
legal tradeoffs; visual or functional acceptance of a delivery; tasks still blocked after the fix rounds; tasks agents
propose; pushes or overrides your settings route to you; and work that looks stuck or runs long.

**A decision doesn't stop the queue.** Only the affected task and its dependents wait. Your answer clears that blocker,
and the work resumes once its remaining dependencies are satisfied, without restarting the project.

Decisions come with context and a recommendation. Ravenseat shows which work is blocked and what your answer would
unlock, most impact first. You can answer through Claude Code (`/ravenseat:decide`) or the optional board.

**You remain responsible for the requirements, architecture, and delivered product.** Passing checks cannot prove that
an agent understood what you wanted. Each delivery lists what the agent assumed: review assumptions and consequential
changes before accepting them.

## How do you know the agents got it right?

A green check only shows what the check looks at. Three tools each answer a narrower question:

- **Does the new test show the fix?** With Red on base on (set `gates.redOnBase` to your test command; off by
  default), `ravenseat receive` runs the track's new or changed tests on the delivered commit, then again with the rest of
  the change taken away. At least one should fail without the change. If all of them pass without it too, the receive
  output and the review package warn that the tests do not show the change works. It is a warning, not a stop: a pure
  refactor under existing tests is right to have no failing test, and a test can also fail on the old code for another
  reason, such as importing a module the change adds. [Red on base](plugin/docs/queue/checks-and-gates.md#red-on-base)
- **Does your guard catch what it is meant to catch?** `ravenseat guards prove G-<n>` breaks the guarded code on
  purpose in a throwaway copy of HEAD (it undoes the fix of the task that built the guard, or applies a patch you
  name), runs the guard's command and records CATCHES, PARTIAL or BLIND. The result is about that one break, not every
  possible bug. A guard that is already red without the break gives no verdict.
  [Guard registry](plugin/docs/checks.md#the-guard-registry-and-repeated-failures)
- **Did it build what you asked for?** Acceptance criteria are locked when a task starts. In full mode the gap
  reviewer (off by default: `ravenseat helpers on reviewer-gap`) compares the delivery with the mission point by point
  and answers MET, NOT MET or UNCLEAR for each criterion. A NOT MET is a high finding.
  [Helper agents](plugin/docs/orchestration.md#helper-agents)

## What happens when something goes wrong?

- **A red check** gets a fix round by a fresh agent on the same branch. Still red after the rounds, it becomes a
  decision for you.
- **Which merge broke the base branch?** `ravenseat bisect --cmd "npm test"` runs `git bisect` over the base branch's
  merges (by default the last 20 commits on its first-parent line) in a temporary copy, never in your checkout. It needs a command that is green at the
  good end and red at the bad end; otherwise nothing is bisected. It names the first bad merge and its task, and prints
  the `undo` line for it.
- **Take one task back out.** `ravenseat undo <id> --dry` shows the plan: the files, later tasks that share a file or
  depend on it, hand commits that touch the same files, and the tasks that will wait for it again. Without `--dry` it
  asks y/N, then reverts the merge as one new local commit (`git revert -m 1`, so history is kept; nothing is forced,
  reset or pushed) and runs the base check on the new tip. A revert that conflicts is aborted, with the steps to do by
  hand.
- **An interrupted merge** (Ctrl-C, a crash) finishes with `ravenseat merge <id> --resume`.

## Your project remembers

Write a design choice, a building block to reuse or a stack rule once, in the project catalog (`docs/queue/catalog/`,
tracked in git). When the queue writes a mission, it picks the parts that meet the files the task owns or reads, within
a fixed size cap. A design choice the owner accepted is binding; a proposed one is only a suggestion. The reviewers get
the same excerpt, so a helper written again or a broken design rule becomes a finding. Only you accept a design choice.
[Project catalog](plugin/docs/catalog.md#the-excerpt-in-the-mission-and-the-review-package)

## The board is optional

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/dark-01-queue.jpg">
    <img src="assets/screenshots/light-01-queue.jpg" alt="The board's Queue room: cards in In queue, In progress, Review and Built, the focus line and the next task to start" width="800">
  </picture>
</p>

Ravenseat works entirely through Claude Code. The optional local board is a wider view of the same orchestrator, not a
separate workflow or another system you need to keep synchronized. Open it with `/ravenseat:board`. It shows
decisions, the queue, dependencies, focus areas, checks, statistics, plans and settings. Its controls have matching
`ravenseat` commands and use the same state and guards. Weakening a guard requires deliberate confirmation and is logged.

[Take the board tour](plugin/docs/board.md#a-tour) · [CLI parity](plugin/docs/cli-parity.md)

## Why the architecture matters

Ravenseat coordinates work across sessions, failures and concurrent agents:

1. **Persistent state and recovery.** Tasks, plans and decisions live in files. Ravenseat can recover interrupted merges,
   detect abandoned agents and protect uncommitted changes during merges. [Guide](plugin/docs/guide.md#what-it-solves)
2. **Isolated execution and serialized merges.** Each task uses its own Git worktree and branch. Dependencies govern
   dispatch, and merges happen one at a time. Queue updates and merges are designed to survive interruptions without
   losing tasks or silently marking unfinished work complete. In one private project, roughly 1,200 tasks finished in
   three weeks; measured medians were about 60 agent turns for code tasks and 105 for database tasks.
   [Orchestration](plugin/docs/orchestration.md) · [Measurements](plugin/docs/costs.md#measured-median-cost-per-finished-task-subagents-only)
3. **Guards beyond prompts.** Claude Code hooks and Ravenseat's CLI check the commands queue agents run and block the pushes
   and control-file writes they recognize, while the orchestrator owns check records. These mechanisms are not a
   security sandbox. [Red team](plugin/docs/redteam.md)

## Guarantees and limits

### Enforced safeguards

- **Independent check records.** Each run is recorded by Ravenseat with the commit SHA, and merge and push read only
  that record (the default; letting CI or the agent's own run count is a logged, weakened setting).
- **Queue-agent push protection.** Claude Code hooks block recognized push commands from queue agents. By default
  the main session pushes only when you ask. Hooks inspect commands, not every possible effect of executed code.
- **Protected control files.** Hooks block recognized queue-agent writes to `CLAUDE*.md`, `.claude/`, Git hooks,
  Git config and queue configuration. A direct write from the main session asks you first.
- **Focused-test protection.** A new `.only`, `fit` or `fdescribe` stops the merge. Deleted tests and new skip
  markers are flagged for review.
- **Protected paths.** A change to CI config, lockfiles or Ravenseat's own scripts stops the merge unless the task
  owns the file or you approve it. In lite mode (the default), lockfiles and other dependency files only warn.
- **Explicit overrides.** An override opens Claude Code's permission dialog, so an agent cannot approve one by writing
  an approval into its report.
- **A fixed finish line.** A task's completion criteria are locked when execution begins.

### What Ravenseat does not guarantee

- **It is not a security sandbox.** Queue agents run as your OS user. Hooks inspect commands, but do not inspect
  the contents of scripts those commands execute; a blocked action may be expressed another way. Hooks fail open if
  they crash. Keep production credentials off the machine and use Claude Code permissions or sandboxing for stronger isolation.
- **Green checks do not guarantee correct software.** Without meaningful tests a green merge shows little;
  `ravenseat doctor` warns when a project has no checks.
- **It cannot replace architectural judgment.** That stays with you.
- **It is a young project.** Public since late October 2026 and released often. Developed on Windows, tested on
  Windows and Linux.

The full list, with the test behind each guarantee: [red team](plugin/docs/redteam.md) ·
[guarantees and limits](plugin/docs/guide.md#guarantees-and-limits)

## What Ravenseat runs, sends and fetches

Ravenseat is plain, readable Node.js in `plugin/`. It has no telemetry, no analytics and no server of its own. Its
state lives in your project (`scripts/.queue/`, `plans/`, `docs/`).

- **Runs locally:** Node.js scripts, called by its hooks, skills and the `ravenseat` command; `git` in your
  repository and its worktrees; your project's own check commands (tests, lint, build) as you configure them; and
  Claude Code itself, to start queue agents.
- **The board:** an optional local web server that listens on `127.0.0.1` only and reads the same files.
- **GitHub, through your own `gh` login, only when you use the feature:** CI status and logs (the optional CI watch after a push), repository
  visibility, branch protection, and issue import (`issues import`). `git push` and `git fetch` go to your own remote,
  and a push happens only when you ask for one.
- **Anthropic, only if you set up cloud tracks:** `ravenseat cloud send` sends the task text to the routine trigger
  URL you configure (`api.anthropic.com`), with the trigger token you put in an environment variable. Nothing else
  reads or sends that token.
- **A web page, only on request:** `ravenseat plan doc` can read a public page you name as a plan source (GET only,
  no login, 10 second limit). A repository visibility check may call the public GitHub API without credentials.

Nothing is fetched or installed at run time: Ravenseat has no runtime dependencies to download.

## What about cost?

Ravenseat aims to reduce supervision, not promise cheaper code generation. Smaller conversations reduce repeated
context costs; setup offers automatic compaction at 300k tokens. In one before-and-after measurement on the same model:

| Metric | Compaction near 1M | Compaction at 300k |
|---|---|---|
| Main chat: median context per turn | 464k | 183k |
| Main chat: cost per turn | $0.157 | $0.065 |
| Subagents: cost per turn | $0.109 | $0.056 |

### What orchestration costs

Against a well-kept chat also compacting at 300k, both cost about $12 per 1,000 inserted lines in the last measured
week, the queue's checks included. Across all 19 days, the plain chat was cheaper per line. Checks and review were
about a third of queue spending; with them taken out of both, the two approaches were about cost-neutral in this
sample.

Starting a new chat with handover notes cost approximately the same as compaction at a comparable context size.
After compaction, dispatching resumed in about 6 turns, versus about 17 after a new-chat handover. These observations come
from one developer, two repositories and a few weeks, not a controlled benchmark.

Amounts are API-equivalent list prices; subscription users consume quota rather than pay those dollar amounts.
`ravenseat cost` tracks spending and can flag unusual token use and inefficient file reads;
`ravenseat limit dailyBudget <usd>` limits new starts. [Measurements and methodology](plugin/docs/costs.md)

## Is Ravenseat for you?

**Yes, if:**
- your project spans multiple sessions, days, or weeks;
- you want agents to work independently without managing every handoff;
- your project has meaningful automated checks;
- you want parallel execution without manually coordinating Git worktrees and merges;
- you want to return to progress reports and decisions rather than unfinished conversations.

**Probably not, if:**
- your change is small and fits in one session;
- you have no meaningful way to validate generated changes;
- you don't need persistent planning, dependencies, or concurrent execution.

## Why not just use subagents and worktrees manually?

You can. For a handful of independent tasks, Claude Code's existing capabilities may be all you need. Ravenseat
becomes useful when the coordination itself takes significant time: keeping the plan, tracking dependencies, selecting
work, reconciling branches, verifying delivered commits, recovering from failures and keeping state between sessions.

## Going further

- **Lite and full mode.** Start with a simple queue. [Full mode](plugin/docs/full-mode.md) adds focus-driven
  execution, file ownership, risk classes and specialist reviewers. Security-sensitive changes can trigger additional
  review even in ordinary tasks, and serious findings can block merges.
- **Planning and priorities.** Areas, plans and features in a plan register, with a roadmap of Waiting on you, Now,
  Next and Later. [Plan register](plugin/docs/plan-register.md)
- **Machine-aware concurrency.** Fewer agents start as free memory drops, and heavy check runs take turns.
  [Machine load](plugin/docs/full-mode.md#my-pc-chokes-on-parallel-builds)
- **Optional cloud execution.** Eligible tasks can run in Claude Code cloud sessions while your local machine is off.
  Returned changes are verified locally before merging. Disabled by default and requires additional security setup.
  [FAQ](plugin/docs/faq.md#are-cloud-sessions-safe-to-turn-on)

<p align="center"><img src="assets/screenshots/light-08-plans-roadmap.jpg" alt="The Plans room on the Roadmap: Waiting on you, Now, Next, Later and Done as columns" width="800"></p>

### Improving your project's checks

The Checks system inspects your project's tests, CI, linting, security tools, and validation configuration to identify
gaps and opportunities. Repeated failures can reveal weaknesses worth turning into permanent regression checks.

Suggestions are prioritized. You can dismiss them, enable existing tools, or send an investigation to an agent. The
agent proposes an implementation plan, and you decide what gets built.

Over time, recurring failures can become stronger validation rather than recurring manual work.

[Explore the Checks system](plugin/docs/checks.md)

## Documentation

**Getting started:** [Guide](plugin/docs/guide.md) · [Commands](plugin/docs/commands.md) · [FAQ](plugin/docs/faq.md) ·
[INSTALL.md](INSTALL.md) (vendored install)

**Using Ravenseat:** [Board tour](plugin/docs/board.md#a-tour) · [CLI parity](plugin/docs/cli-parity.md) ·
[Full mode](plugin/docs/full-mode.md) · [Plan register](plugin/docs/plan-register.md) · [The Checks tab](plugin/docs/checks.md)

**Architecture and evidence:** [Orchestration](plugin/docs/orchestration.md) ·
[Queue reference](plugin/docs/queue.md) · [Catalog](plugin/docs/catalog.md) · [Red team](plugin/docs/redteam.md) ·
[Costs](plugin/docs/costs.md) · [Why I built it](plugin/docs/why-i-built-it.md) · [Changelog](CHANGELOG.md)

## Development

```
npm install
npm test                # the whole suite; run it before every push
npm run test:changed    # only the tests your change can reach; run it before each commit
```

A new file in the data folder is registered as a family in `plugin/scripts/orchestrator/lib/store/families.js` and
written through the storage layer ([ARCHITECTURE.md, the storage layer](ARCHITECTURE.md#the-storage-layer)).

## Just for fun

<p align="center"><img src="assets/infographics/ai-reviews.webp" width="800" alt="For fun: Ravenseat as reviewed by four AIs in incognito mode (Fable 5.2, Gemini, ChatGPT and Grok), each given the README and docs and asked for a five-line review with stars and humor. All four gave 4 out of 5. A footnote says half of them could not count to five."></p>

## License

MIT. See [LICENSE](LICENSE). Third-party material and credits are in [NOTICE](NOTICE).

## The idea behind the name

Ravenseat is named after Odin's high seat, Hliðskjálf, from which Odin could see every world while the ravens brought
news. You sit in the seat. Your agents fly out, do the work, and return with the results.

Ravenseat grew out of a queue built inside a real Claude Code project that had become too large to manage through
individual conversations. [The longer story](plugin/docs/why-i-built-it.md)

Created by Vegard Cowie Jørgensen.
