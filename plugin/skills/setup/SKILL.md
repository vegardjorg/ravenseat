---
name: setup
description: 'Set up the current project for the work queue (Ravenseat plugin): queue.config.json, docs, CLAUDE.queue.md, .gitignore, recommended settings, the empty queue, a smoke test, and optionally the user''s own TODOs and plans as queue entries. Use when the user types "/ravenseat:setup", "set up the queue", "install the queue in this project", or when a queue command says there is no queue.config.json.'
disable-model-invocation: true
---

# /ravenseat:setup: set up this project for the work queue

You set up the CURRENT project. Ask the user where a step says ASK. Do not push anything.
Extra instructions from the user: **$ARGUMENTS** (empty = none).
`<dataFolder>` is the `dataFolder` in `queue.config.json`, default `scripts/.queue`.

**Fast path:** a first setup is steps 0 to 3 and asks ONE question (step 1). Everything else starts on a safe default
(lite, the checks setup detects, guided, 3 tracks at once). The sections under "Later" wait until the first task is
done, the user asks, or `/ravenseat:tune`; do not ask them in a first setup unless the user picked full mode.

**Details:** `${CLAUDE_PLUGIN_ROOT}/docs/queue/skill-setup-details.md` has the full text of each step under the same
heading. Read only the section of the step you are on (Grep the heading, Read with `offset`/`limit`).

## 0. Check

- `node --version` 20 or newer; note the integration branch.
- `ravenseat setup --dry`: on a `PRECHECK:` line ASK the owner once; on a yes run only what it names (`git init`,
  `git config user.name`/`user.email` in this repo, never `--global`, a first commit). Setup never does these itself.
  An `INFO:` scope line: tell the user in one sentence and go on; never run `claude plugin` commands for them.
- `ravenseat` not found: use `node "${CLAUDE_PLUGIN_ROOT}/scripts/orchestrator/ravenseat.mjs"` in every step.
- Already set up (dry run does not say `still on the example values`): say so. After a plugin update (show, doctor or
  the board says setup is behind) run `ravenseat setup --upgrade`: settings, permissions and the project copies in one
  run; it stops and names the restart when this session still runs the old version. Then `ravenseat show`, stop.

## 1. One question

From the dry run, name the checks setup found (`gates.quick`/`gates.full`). Then ASK ONE question with three answers:
- **Recommended:** the shared files (the `@CLAUDE.queue.md` line in `CLAUDE.md`, the recommended settings in
  `.claude/settings.json`), lite mode, the checks it found, guided, 3 tracks at once.
- **Local:** the same in the personal files (`CLAUDE.local.md`, `.claude/settings.local.json`).
- **Full mode:** the recommended files, then the full-mode questions (migrations, areas; details "2.").
No answer: write nothing and stop. Details "1. Write" says what the line and the settings do.

## 2. Write the project files

`ravenseat setup --claude-md --settings` (local: `--claude-md local --settings local`); nothing existing is replaced.
Check `projectName`, `baseBranch` and the checks setup filled from `package.json` (or the stack's equivalent); fix only
what is plainly wrong, without a question. Full mode: the rest of details "2.".
`ravenseat doctor`: a `secrets` FAIL now (a key in git must be changed, not only removed); every other row waits.

## 3. Create the queue, smoke test it, commit and record

Lite: `ravenseat init --lite`, `ravenseat limit maxConcurrent 3`, `ravenseat add "Demo task" --mission "…"`,
`ravenseat show`, `ravenseat set T-001 cancelled`.
Full: write `<dataFolder>/demo-task.json` with Write (a file, never a quoted `--json`), then `ravenseat init --full`,
`ravenseat limit maxConcurrent 3`, `ravenseat plan areas`, `ravenseat add --file <dataFolder>/demo-task.json`,
`ravenseat show`, `ravenseat next`, `ravenseat set EX-1 cancelled`, `ravenseat project example --delete`. Before the last
one ASK whether to keep it (`ravenseat project example --rename <id>`).
MACHINE IS FULL from `next` is the load limit working, not a failed setup. Guided is the default: run `ravenseat guidance quiet` only when the user asks.
The board: `/ravenseat:board`; never stop it by killing node by name. The task JSON: details "3.".

Then, in this order:
- Commit: `git add` then `git commit -m "chore: set up the Ravenseat work queue" -- queue.config.json docs/queue
  CLAUDE.queue.md .gitignore` (plus the files step 2 changed, never the `local` files). Do not push unless the user
  asks. Details "5. Commit".
- Record: `ravenseat setup --record` (without it a setup done in the chat is not recorded).
- Tell the user how to start: the skills, `ravenseat help`, `ravenseat doctor`, and the three chat lines ("as
  recommended", "stop new tasks", "push"), then one sentence on what waits (the sections below, after the first
  finished task or with `/ravenseat:tune`). Details "7. Tell the user how to start".

## Later (after the first finished task, or when the user asks)

Not part of a first setup. Each is one question and changes only what the user says yes to.

### Safety basics (one question)

`ravenseat doctor`. ASK one question (`productionBranch`; the CI workflow `ravenseat setup --ci` only with no CI on
GitHub) and write only the yeses. Do not run kickstart unless asked; deploy commands stay empty unless named. Details
"Safety basics".

### Parallel tracks and spending (one question)

Limits are not advice, so this is asked also after "my own setup". Run `ravenseat machine`, then ASK one question with
two parts: how many tracks at once (the first setup set 3; `ravenseat limit maxConcurrent <n>` on a yes; recommend the
lower of the suggestion and the gate line), and for pay per use a daily limit (`ravenseat limit dailyBudget <usd>`; a
subscription may skip it). No answer: change nothing. Details "Parallel tracks and spending".

### What the project has, and what to add (one question)

Not after "my own setup". `ravenseat checks` (runs nothing), at most eight lines, ASK one question: Not now
(recommended) / one suggestion / `ravenseat checks off`. Never add more than the user picked. Details "What the project has".

### Checks that are off (one question for all, once)

Only with a `TIP:` line: ASK ONE question for all of them; `On:` per yes, `No:` per no; no answer: change nothing and
do not ask again. Details "Checks that are off".

## 4. Bring in the user's own work

Later too. ASK whether to look through notes, TODOs and plans. On yes show the proposal before writing anything, add
only what the user said yes to (lite: queue tasks only), and never copy document contents into the register. Details "4.".
