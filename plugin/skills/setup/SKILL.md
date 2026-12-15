---
name: setup
description: 'Set up the current project for the work queue (Ravenseat plugin): queue.config.json, docs, CLAUDE.queue.md, .gitignore, recommended settings, the empty queue, a smoke test, and optionally the user''s own TODOs and plans as queue entries. Use when the user types "/ravenseat:setup", "set up the queue", "install the queue in this project", or when a queue command says there is no queue.config.json.'
disable-model-invocation: true
---

# /ravenseat:setup: set up this project for the work queue

You set up the CURRENT project. Ask the user where a step says ASK. Do not push anything.
Extra instructions from the user: **$ARGUMENTS** (empty = none).
`<dataFolder>` is the `dataFolder` in `queue.config.json`, default `scripts/.queue`.

**Details:** `${CLAUDE_PLUGIN_ROOT}/docs/queue/skill-setup-details.md` has the full text of each step under the same
heading. Read only the section of the step you are on (Grep the heading, Read with `offset`/`limit`).

## 0. Check

- `node --version` 20 or newer; note the integration branch.
- `ravenseat setup --dry`: on a `PRECHECK:` line ASK the owner once; on a yes run only what it names (`git init`,
  `git config user.name`/`user.email` in this repo, never `--global`, a first commit). Setup never does these itself.
  An `INFO:` scope line: tell the user in one sentence and go on; never run `claude plugin` commands for them.
- `ravenseat` not found: use `node "${CLAUDE_PLUGIN_ROOT}/scripts/orchestrator/ravenseat.mjs"` in every step.
- Already set up (dry run does not say `still on the example values`): say so, run `ravenseat show`, stop.

## 1. Write the project files

`ravenseat setup --dry`, then ASK in one question: the `@CLAUDE.queue.md` line in `CLAUDE.md`, and the recommended
settings in `.claude/settings.json` (recommend yes to both; third answer: local). Run `ravenseat setup` with
`--claude-md` and/or `--settings` (or `local`) for each yes; nothing existing is replaced. Details "1. Write".

## 2. Configure queue.config.json

ASK: lite (recommended for a first run) or full. Fill `projectName`, `baseBranch` and `gates.quick`/`gates.full`
(propose from `package.json` scripts; empty lists allowed); full also `migrations` and `areas` (ASK). Details "2.".

### Safety basics (one question)

`ravenseat doctor`; a `secrets` FAIL first (a key in git must be changed, not only removed). ASK one question
(`productionBranch`; the CI workflow `ravenseat setup --ci` only with no CI on GitHub) and write only the yeses. Do not
run kickstart unless asked; deploy commands stay empty unless named. Details "Safety basics".

### How much guidance (one question)

Once, after init: on "my own setup" run `ravenseat guidance quiet`. Details "How much guidance".

## 3. Create the queue and smoke test it

Lite: `ravenseat init --lite`, `ravenseat add "Demo task" --mission "…"`, `ravenseat show`,
`ravenseat set T-001 cancelled`.
Full: write `<dataFolder>/demo-task.json` with Write (a file, never a quoted `--json`), then `ravenseat init --full`,
`ravenseat plan areas`, `ravenseat add --file <dataFolder>/demo-task.json`, `ravenseat show`, `ravenseat next`,
`ravenseat set EX-1 cancelled`, `ravenseat project example --delete`. Before the last one ASK whether to keep it
(`ravenseat project example --rename <id>`). THE MACHINE IS FULL from `next` is the load limit working, not a failed
setup. The board: `/ravenseat:board`; never stop it by killing node by name. The task JSON: details "3.".

### Parallel tracks and spending (one question)

Also after "my own setup": limits are not advice. Run `ravenseat machine`, then ASK one question with two parts: how
many tracks at once (`ravenseat limit maxConcurrent <n>`; recommend the lower of the suggestion and the gate line), and
for pay per use a daily limit (`ravenseat limit dailyBudget <usd>`; a subscription may skip it). No answer: change
nothing. Details "Parallel tracks and spending".

### What the project has, and what to add (one question)

Not after "my own setup". `ravenseat checks` (runs nothing), at most eight lines, ASK one question: Not now
(recommended) / one suggestion / `ravenseat checks off`. Never add more than the user picked. Details "What the project has".

### Checks that are off (one question for all, once)

Only with a `TIP:` line: ASK ONE question for all of them; `On:` per yes, `No:` per no; no answer: change nothing and
do not ask again. Details "Checks that are off".

## 4. Bring in the user's own work

ASK whether to look through notes, TODOs and plans. On yes show the proposal before writing anything, add only what
the user said yes to (lite: queue tasks only), and never copy document contents into the register. Details "4.".

## 5. Commit

`git add` then `git commit -m "chore: set up the Ravenseat work queue" -- queue.config.json docs/queue CLAUDE.queue.md
.gitignore` (plus the files step 1 or `--ci` changed, never the `local` files). Do not push unless the user asks.
Details "5. Commit".

## 6. Record the setup

Last, `ravenseat setup --record` (without it a setup done in the chat is not recorded).

## 7. Tell the user how to start

The skills, `ravenseat help`, `ravenseat doctor`, and the three chat lines ("as recommended", "stop new tasks",
"push"). Details "7. Tell the user how to start".
