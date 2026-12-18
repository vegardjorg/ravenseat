---
name: setup
description: 'Set up the current project for the work queue (Ravenseat plugin): queue.config.json, docs, CLAUDE.queue.md, .gitignore, recommended settings, the empty queue, a smoke test, and optionally the user''s own TODOs and plans as queue entries. Use when the user types "/ravenseat:setup", "set up the queue", "install the queue in this project", or when a queue command says there is no queue.config.json.'
disable-model-invocation: true
---

# /ravenseat:setup: set up this project for the work queue

You set up the CURRENT project. Ask the user where a step says ASK. Do not push anything.
Extra instructions from the user: **$ARGUMENTS** (empty = none).
`<dataFolder>`: the `dataFolder` in `queue.config.json`, default `scripts/.queue`.

**Fast path:** a first setup is steps 0 to 3 with ONE question (step 1); the rest starts on safe defaults (lite, the
checks setup detects, guided, 3 tracks). "Later" waits for the first finished task, the user, or `/ravenseat:tune`
(full mode asks it at once).

**Details:** `${CLAUDE_PLUGIN_ROOT}/docs/queue/skill-setup-details.md`, same headings. Read only the current step's
section (Grep the heading, Read with `offset`/`limit`).

## 0. Check

- `node --version` 20 or newer; note the integration branch.
- `ravenseat setup --dry`: on a `PRECHECK:` line ASK once; on a yes run only what it names (`git init`, `git config
  user.name`/`user.email` in this repo, never `--global`, a first commit). `INFO:` line: one sentence, go on; never
  run `claude plugin` commands for them.
- `ravenseat` not found: `node "${CLAUDE_PLUGIN_ROOT}/scripts/orchestrator/ravenseat.mjs"` in every step.
- Already set up (no `still on the example values`): say so, `ravenseat show`, stop. Setup behind after a plugin
  update: `ravenseat setup --upgrade` (details "0.").

## 1. One question

Name the checks the dry run found (`gates.quick`/`gates.full`), then ASK ONE question with three answers:
- **Recommended:** shared files (`@CLAUDE.queue.md` in `CLAUDE.md`, settings in `.claude/settings.json`), lite, the
  found checks, guided, 3 tracks.
- **Local:** the same in `CLAUDE.local.md` and `.claude/settings.local.json`.
- **Full mode:** the recommended files, then the full-mode questions (details "2.").
No answer: write nothing, stop. Details "1. Write".

## 2. Write the project files

`ravenseat setup --claude-md --settings` (local: `--claude-md local --settings local`); nothing is replaced. Fix only
a plainly wrong `projectName`, `baseBranch` or check, without a question. Full mode: the rest of details "2.".
`ravenseat doctor`: act now only on a `secrets` FAIL (a key in git is changed, not only removed).

## 3. Create the queue, smoke test it, commit and record

Lite: `ravenseat init --lite`, `ravenseat limit maxConcurrent 3`, `ravenseat add "Demo task" --mission "…"`,
`ravenseat show`, `ravenseat set T-001 cancelled`.
Full: Write `<dataFolder>/demo-task.json` (never a quoted `--json`), then `ravenseat init --full`, `ravenseat limit
maxConcurrent 3`, `ravenseat plan areas`, `ravenseat add --file <dataFolder>/demo-task.json`, `ravenseat show`,
`ravenseat next`, `ravenseat set EX-1 cancelled`; before `ravenseat project example --delete` ASK whether to keep it
(`ravenseat project example --rename <id>`).
MACHINE IS FULL from `next` is the load limit, not a failure. `ravenseat guidance quiet` only on request. Board:
`/ravenseat:board`; never kill node by name. Details "3.".

Then, in order:
- Commit: `git add`, then `git commit -m "chore: set up the Ravenseat work queue" -- queue.config.json docs/queue
  CLAUDE.queue.md .gitignore` (plus step 2's files, never `local` ones). No push. Details "5. Commit".
- Record: `ravenseat setup --record` (else a chat setup is not recorded).
- Tell the user how to start: the skills, `ravenseat help`, `ravenseat doctor`, the three chat lines ("as
  recommended", "stop new tasks", "push"), one sentence on what waits. Details "7. Tell the user how to start".

## Later (after the first finished task, or on request)

Each is one question and changes only the yeses.

### Safety basics (one question)

`ravenseat doctor`, then ASK (`productionBranch`; `ravenseat setup --ci` only with no CI on GitHub). No kickstart
unless asked; deploy commands stay empty unless named. Details "Safety basics".

### Parallel tracks and spending (one question)

Also after "my own setup". `ravenseat machine`, then ASK: tracks at once (`ravenseat limit maxConcurrent <n>`;
recommend the lower of the suggestion and the gate line) and, for pay per use, a daily limit (`ravenseat limit
dailyBudget <usd>`). No answer: no change. Details "Parallel tracks and spending".

Presets (one question): run ravenseat setup --preset <solo|team|unattended> --dry, ASK solo (recommended for one developer) / team / unattended, then run it without --dry on a yes. Details "Solo, team or unattended".
### What the project has, and what to add (one question)

Not after "my own setup". `ravenseat checks` (runs nothing), at most eight lines, ASK: Not now (recommended) / one
suggestion / `ravenseat checks off`. Never add more than picked. Details "What the project has".

### Checks that are off (one question for all, once)

Only with a `TIP:` line: ASK ONE question for all; `On:` per yes, `No:` per no; no answer: no change, never ask
again. Details "Checks that are off".

## 4. Bring in the user's own work

Later too. ASK whether to look through notes, TODOs and plans; show the proposal before writing, add only the yeses
(lite: queue tasks only), never copy document contents into the register. Details "4.".
