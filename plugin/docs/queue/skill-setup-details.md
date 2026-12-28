# /ravenseat:setup: the details

The full text of the setup skill (`${CLAUDE_PLUGIN_ROOT}/skills/setup/SKILL.md`). The skill keeps a short core,
because Claude Code puts the body of every skill used in a session back after each compaction. Read only the section
the core names, when that step comes up (Grep for the heading, then Read with `offset`/`limit`).

## Introduction

You set up the CURRENT project. Ask the user where a step says ASK. Do not push anything.
Extra instructions from the user: **$ARGUMENTS** (empty = none).
`<dataFolder>` is the `dataFolder` in `queue.config.json`, default `scripts/.queue`.

**Fast path:** a first setup is steps 0 to 3 of the core and asks ONE question (the core's step 1: Recommended, Local
or Full mode). Everything else starts on a safe default: lite mode, the checks setup detects, guided, 3 tracks at
once. The core's "Later" sections (safety basics, parallel tracks and spending, what the project has, checks that are
off, bringing in the user's own work) wait until the first task is done, the user asks, or `/ravenseat:tune`; do not
ask them in a first setup unless the user picked full mode.

## 0. Check

- `node --version` is 20 or newer. Note the main integration branch (often `main`, sometimes `develop` or `staging`).
- `ravenseat setup --dry` starts with a `PRECHECK:` line when the folder is not a git repo, has no commit, or has no
  git identity. ASK the owner once with that line, and on a yes run only what it names (`git init`, `git config
  user.name` and `user.email` in this repo, never `--global`, and a first commit). Setup never does these itself.
- A `PRECHECK:` line also names the scope Ravenseat runs from. From user scope an `INFO:` line follows: project scope
  is recommended (see "Which scope?" in `${CLAUDE_PLUGIN_ROOT}/docs/guide.md`). Tell the user in one sentence and go on; it stops
  nothing, and you never run `claude plugin` commands for them.
- `ravenseat help` works. If `ravenseat` is not found, the plugin's `bin/` folder is not on PATH in this shell: use
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/orchestrator/ravenseat.mjs"` instead of `ravenseat` in every step below.
- If `queue.config.json` already exists and `ravenseat setup --dry` does not say it is `still on the example values`,
  the project is set up: say so, run `ravenseat show`, and stop unless the user asks for more. Otherwise go on: setup
  fills in only the fields still on the example's values and names them.
- After a plugin update, the first `fill`, `add`, `receive`, `merge` or `orchestrator pulse` in the main tree runs
  `ravenseat setup --upgrade` itself: settings, permissions and project copies are brought up to date in one run. One line
  says what changed, with the commit command, and names a file it left alone because your edit conflicts. When setup is
  still behind, the line says why: run the command, or restart Claude Code if this session still runs the old version.
  Then `ravenseat show`, and stop.

## 1. Write the project files

Show the plan first: `ravenseat setup --dry`. Then ASK the user two things in one question:
- may it add the line `@CLAUDE.queue.md` to `CLAUDE.md` (the queue's rules for Claude: batch push, pathspec commits,
  worktree rules)?
- may it add the recommended settings to `.claude/settings.json` (it lists them: a 5 minute prompt cache for subagents,
  compaction at 300k context, worktrees from HEAD)? A plugin cannot set these itself, and they apply to the whole
  project. Recommend yes to both: without the line Claude does not know the queue's rules, and without the settings
  sessions can cost more and worktrees may not start from HEAD; a no leaves the files as they are.

Then run `ravenseat setup` with `--claude-md` and/or `--settings` for what the user said yes to. Nothing existing is replaced.
A user who keeps Ravenseat local (out of the shared files) gets `--claude-md local` (the line goes to `CLAUDE.local.md`)
and `--settings local` (`.claude/settings.local.json`); offer that as the third answer. A later plain `--settings`
keeps that choice and names the file it used.
In a first setup this is the core's ONE question with three answers: Recommended (the shared files, lite mode, the
checks setup found, guided, 3 tracks at once), Local (the same in the personal files) and Full mode (the recommended
files, then the full-mode questions in "2."). No answer: write nothing and stop.
The queue's data lives in `<dataFolder>`. When the user wants it somewhere else (for example `.ravenseat/data`), add
`--data-folder <dir>` to both runs: a new `queue.config.json` gets it, and `.gitignore` and `setup-base/` use it at once.
These are setup flags, not settings.

## 2. Configure `queue.config.json`

ASK first: **lite (recommended for a first run)** or full? Lite is the core loop only: add a task with just a title,
the agents do it, you merge; questions for the user still wait on the board. Full adds classes, value, focus, the
batch queue, the plan register and helper agents. Lite: fill in only `projectName`, `baseBranch` and the gates below,
skip `areas`, and in step 3 run `ravenseat init --lite` with the lite smoke test. Full: `ravenseat init --full`, and everything
below. The user can switch later with `ravenseat mode full` or `ravenseat mode lite`.

Fill in, asking the user where you are not sure:
- `projectName`: a short name. `baseBranch`: `ravenseat setup` has set it to the current branch, so check it. Only when you are not sure, ask: "Which branch should finished work be merged into?"
  (technical name: `baseBranch`, the one branch tracks start from and merge into).
- One commit per task or a merge commit: do not ask. When the user brings it up, say what happens first ("each task
  becomes one commit on the base"), then the name: `merge.strategy` `squash`.
- `gates.quick` and `gates.full`: the project's real check commands (type check, lint, tests). `ravenseat setup` has set what it could read from the project. Check them: read `package.json`
  scripts (or the equivalent for the stack) and propose them; empty lists are allowed (gates then pass trivially, and the
  push guard, `ravenseat receive` and `ravenseat merge` say that no checks ran).
- `migrations`: only if the project has numbered database migrations. Otherwise leave `folder` as `null`.
- `areas`: ASK which areas the product has (for example "auth", "billing", "mobile"); use the answer for `areas`
  and `projectAreaSuggestion`. A project with no area needs no entry (it shows as `without-area`).
- `reviewers`, `board.port`, `board.title`: the defaults are fine to start with.

Keys starting with `_` or `$` are comments.

### Safety basics (one question)

Run `ravenseat doctor` and read its baseline lines (`secrets`, `gates`, `ci`, `lockfile`, `prod`, `largefile`). Tell the
user in plain words what it found (a FAIL under `secrets` first: a key in git must be changed, not only removed). Then
ASK one question, and write only what the user says yes to:
- "Which branch do your users get (production)?" Technical name: `productionBranch` (leave `null` if they do not know). If it is
  the same as `baseBranch`, say once that every batch push then goes straight to production; their call.
- Only when doctor says `no CI config found` and the project is on GitHub: "Should GitHub run your checks by itself each
  time something is pushed?" Then the technical line: "a GitHub Actions workflow, `.github/workflows/ravenseat-gates.yml`,
  runs `gates.quick` on every push and pull request; you add your runtime setup step, for example setup-node and npm ci." On yes, run `ravenseat setup --ci`. It never overwrites an existing workflow. It
  also writes `ravenseat-full.yml` (`gates.full` on `batch/` branches, for the CI proof); `push.ciProof` stays off until the user turns it on. For
  other hosts, point to the README section "Safety baseline" instead of writing anything.
- When checks are missing, say that `/ravenseat:kickstart` takes them one step at a time, whenever the user wants. Do not run it
  as part of setup unless they ask.
- Deploy commands (`deployCommands`) stay empty unless the user names theirs; the push guard then asks before any of
  them runs. The secret check before push is on by default (`secretScan`); mention it, do not change it.

### How you push (asked once, with step 1)

A new project's `ravenseat setup --dry` prints a `PUSH:` block: three choices, a suggestion when this clone's push history
gives one, and the command. ASK it in the same message as step 1's question, in the user's words: what happens first
("Should finished work go to GitHub by itself?"), the technical name (`push.mode …`) on the next line. Without a `Suggested:`
line, give no suggestion of your own. No answer, or "only when I say push": write nothing (`owner`). For the other two, run
the printed command after step 2 with the user's own line, word for word; never write that line for them (it is
recorded, and no hook compares it with the chat). The command turns `push.ciWatch` on with `per-merge` when the project has GitHub Actions. A base that needs pull requests: keep `owner`. A
project that already has a queue is not asked; on request, `ravenseat setup --push` shows the question. The modes:
[The three push modes](configuration.md#the-three-push-modes).

### How much guidance (one question)

Ask once, after the ravenseat init in the next step has made the queue: "Do you want Ravenseat to point out what is missing, like
CI, tests and next steps (recommended if you are new to agents or CI), or do you run your own setup?" On "my own setup", run
`ravenseat guidance quiet`. It stops that advice, the light review, the intake triage and the gate proposals. The safety guards
stay on, and nothing then tells them if no check runs. The board's settings or `ravenseat guidance guided` turn it back.

## 3. Create the queue and smoke test it

Lite:

```
ravenseat init --lite
ravenseat add "Demo task" --mission "Write a one-paragraph note about the repository layout."
ravenseat show
ravenseat set T-001 cancelled
```

Full: first write the task with the Write tool to `<dataFolder>/demo-task.json` (a file, not `--json '...'`, which
Windows PowerShell and cmd quote differently):

```
{"id":"EX-1","title":"Demo task","domain":"demo","class":"U","project":"example","feature":"Demo","mission":"Write a one-paragraph note about the repository layout.","value":5,"content_min":60}
```

```
ravenseat init --full
ravenseat plan areas
ravenseat add --file <dataFolder>/demo-task.json
ravenseat show
ravenseat next
ravenseat set EX-1 cancelled
ravenseat project example --delete
```

`init` creates the queue in `<dataFolder>` (gitignored), with 3 tracks at once. In full mode it has one example project `example` (prefix
`EX-`), and the smoke test cleans up after itself: it cancels EX-1 and deletes `example`, so no example project or task
is left behind. Before the last line, ASK whether the user wants to keep it as their first project; on yes, run
`ravenseat project example --rename <their-id>` and `ravenseat project <their-id> --title "..." --prefix <PREFIX->`
instead of `--delete`. If `ravenseat areas` still lists an `example` area the config no longer has, `ravenseat plan areas --prune` removes it.
If `next` prints THE MACHINE IS FULL, the load limit works as it should on a busy machine; setup did not fail. In lite
mode the project is `tasks` (ids `T-001`, `T-002` ...) and stays. Then tell the user they can open the board with `/ravenseat:board` (Claude starts it in the background
and gives a URL with an access key; never stop it by killing node by name).

### Parallel tracks and spending (one question)

Ask this also when the user chose "my own setup": limits are not advice. Run `ravenseat machine` (it reads cores and
memory and changes nothing). Tell the user in two lines: a new queue starts up to 3 tracks at once by default, this
machine probably fits N (the suggestion, an estimate for a project with light checks), and the daily budget is
off. Say why 3: the number is bounded by the gate slot, not by the cores. One gate slot runs one quick gate at a time
and a quick gate takes minutes to an hour, so one slot keeps about 3 tracks moving (the `Gate line:` row of
`ravenseat machine`); more tracks mostly wait for the slot. Then ASK one question with two parts:
- "How many tracks at once?" Recommend the lower of the suggestion and the gate line's figure. On a number, run
  `ravenseat limit maxConcurrent <n>` (any number is allowed: neither figure is a cap). On "keep 3", change nothing;
  `ravenseat doctor` warns only when the number is above the suggestion, and shows the same suggestion as
  `ravenseat machine`. Say that `ravenseat machine --measure`, run later while the queue is idle, times one quick and
  one full check of this project and gives a better figure (heavy checks or a local database fit fewer tracks); doctor
  and machine then both use that measured figure.
- "Do you pay per use (an API key), and want a daily limit?" On a sum, run `ravenseat limit dailyBudget <usd>`: no new
  tasks start once the day's measured spend reaches it (running ones finish). On a subscription the plan's own limits
  apply and the user may skip this; the figure is measured as API-equivalent, so a number still works as a brake.
  On no answer, change nothing.

### Solo, team or unattended (one question)

ASK one question with three answers and run `ravenseat setup --preset <name> --dry` first to show key, old and new value: **solo** (recommended for one developer at the keyboard: the defaults, writes nothing), **team** (`push.ciWatch github`, `push.pr draft`, and `ravenseat/batch-*` added to `push.allowBranches`, whose other entries stay; prints `setup --ci` and `share on` as next commands, never runs them) or **unattended** (`approvals.mode night`, `limits.dailyBudget 20`; prints the `settings advise` and `notify.command` hints). On a yes run it without `--dry`; it writes existing settings through `settings set` only, and a value that weakens a guard is skipped with one line unless the user adds `--i-understand --by owner`. No answer: no change.

### What the project has, and what to add (one question)

Skip this if the user chose "my own setup" above. Run `ravenseat checks`. It reads the project's files and runs nothing. Tell the
user in at most eight lines: what you found (say that nothing was run, so it shows what is set up, not that it works), and the
top three suggestions with their `why`, in plain words. Then ASK one question, with these answers:
- "Not now" (recommended if they are new): stop here. The suggestions stay on the board's Checks tab.
- One of the suggestions: run `ravenseat checks plan <key> --approved`. Say that it is about N minutes of agent work, uses tokens, and
  ends in a plan and suggested build steps, not code. A suggestion with `action: gates` needs no agent: `ravenseat kickstart gates --apply`. Nor does `action: packs` (review
  signals for the stack): `ravenseat checks packs` shows them, and on the owner's yes `ravenseat checks packs --apply` writes `review.packs`.
- "I do not want this": run `ravenseat checks off`. It removes the Checks tab and this overview. Gates and guards are not touched.

Never add more than the user picked, and do not list the whole catalog unless they ask.

### Checks that are off (one question for all, once)

A new check comes off, and so is the backup of the queue and the plans. Setup prints at most one `TIP:` line, followed by
one `- <name>: ...` line for each that is off (each only once, ever). ASK ONE question for all of them: list them in
plain words from their lines, the one marked `(recommended)` first and as your recommendation, and
let the user pick any, all or none. For each one picked: run the command after `On:` on its line. For the backup, first
ask where it goes (a private repo of its own, or a folder on another disk), run `ravenseat backup on <repo or path>`,
show the user what it says goes in and what never does, and add `--yes` only on their yes. For each one the user
says no to (a "none" is a no to all): run the command after `No:` (`checks dismiss <card>`), which sets the Checks card
aside too, so it does not come back there, and doctor (and for the backup `ravenseat show`) stops naming it; it needs the queue, so
run it after `ravenseat init`. No answer: change nothing and do not ask again; the Checks tab keeps its card. No `TIP:`
line: skip this.

## 4. Bring in the user's own work

ASK: "Do you want me to look through your own notes, TODOs and plans (for example `docs/`, `TODO.md`, `ROADMAP.md`,
TODO/FIXME comments, and GitHub issues if `gh` is available) and add them as plan entries or queue tasks?"

If yes (in lite mode only concrete queue tasks, with `ravenseat add "<title>" --mission "…"`; no plan entries):
1. List what you found (file, short title) and propose for each: plan entry (`ravenseat plan new`) for ideas and larger
   plans, queue task (`ravenseat add`) for concrete, ready work. Show the proposal before writing anything.
2. Plan entries without the user's priority get `"priority": "owner"`, `"maturity": "idea"`,
   `"priority_set_by": "agent"` and a one-sentence `priority_reason`. Each entry needs an existing `project` (create
   projects first, from the user's answer about areas) and `sources` as `[{ "path": "<path>" }]`.
3. Queue tasks you add here go straight to `waiting` and can start at once, so add only the ones the user said yes to
   in step 1. Only tasks an agent adds (`added_by` is a track id, a reviewer or an "... agent") start as `proposed` and
   wait for `ravenseat approve <id>` or Approve on the board.
4. Never copy document contents into the register; point to them with `sources`.

## 5. Commit

The track agents work in git worktrees and only see committed files, so commit the project files before the first
parallel run, with a pathspec:

```
git add queue.config.json docs/queue CLAUDE.queue.md .gitignore
git commit -m "chore: set up the Ravenseat work queue" -- queue.config.json docs/queue CLAUDE.queue.md .gitignore
```

Add `CLAUDE.md` and `.claude/settings.json` to both lists when step 1 changed them (never the `local` files), and
`.github/workflows/ravenseat-gates.yml` and `ravenseat-full.yml` when `ravenseat setup --ci` wrote them. Do not push unless the user asks.

## 6. Record the setup

`ravenseat setup --settings` has already written the setup record (the plugin version this setup was done for, in
`<dataFolder>/setup.json`): skip this step. Only when step 1 ran without `--settings`, run `ravenseat setup --record`:
it writes the record and never adds a settings key.

## 7. Tell the user how to start

Say first, in one line: start a new session so the queue's rules (`CLAUDE.queue.md`) load, then type `/ravenseat:queue`.

- `/ravenseat:queue` runs this chat as the orchestrator; `/ravenseat:add-to-queue` turns a request into queue tasks; `/ravenseat:plans`
  is plan work; `/ravenseat:pick` does one task by hand.
- `/ravenseat:board` starts the board and gives the link; `ravenseat help` is the short list, `ravenseat help all`
  every command and `ravenseat help <command>` one command in full.
- `ravenseat doctor` checks the setup and the project's safety baseline any time.

End with these three short lines, the answers that work in the chat:
- "as recommended", or "all except 2; 2: …": answers every waiting question at once.
- "stop new tasks": running tracks finish, nothing new starts.
- "push": sends the merged work; nothing is pushed before you say it (`push.mode` `owner`; with `per-merge` leave this
  line out and say that each merge is pushed by itself).
