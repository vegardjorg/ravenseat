---
name: add-to-queue
description: Add saved-up or new work to the work queue (`ravenseat`) as right-sized tracks (K 90-120 min, D about 40, D+ 25-30, U about 60; small tasks in the batch queue) with class, project, feature, ownership, dependencies and owner questions; also a plan entry (`/add-to-queue PL-…`). Use on "add to the queue", "/add-to-queue …", or a wish to send work to the continuous queue. Builds nothing itself.
---

# Add to the work queue

What goes in: **$ARGUMENTS** (if empty, ask what to add, or use the tasks the user described in the conversation).

You only ADD work. Do not build, do not start agents, do not run `ravenseat start`/`set`; the orchestrator does that.
`<dataFolder>` is the `dataFolder` in `queue.config.json`, default `scripts/.queue`.

**Details:** `${CLAUDE_PLUGIN_ROOT}/docs/queue/skill-add-details.md` has the full text of each step below, under the
same number and bold title. Read only the step you are on, when it comes up (Grep the title, Read with
`offset`/`limit`). Background: `${CLAUDE_PLUGIN_ROOT}/skills/parallel-wave/SKILL.md` and
`${CLAUDE_PLUGIN_ROOT}/docs/queue.md`.

**Lite mode:** run `ravenseat mode` first. On `lite` skip steps 0 to 5: one `ravenseat add "<title>" --mission "<what,
why, where, how to check it>"` per thing (`--files`, `--depends`, `--priority` only when known); a task that needs the
owner first waits on a registered question with every card field (the `add --json` form: details "Lite mode"). Do
step 0b for more than a few things, then step 7.

0. **Plan entry as input:** `ravenseat plan get <id> --json`; maturity `ready` (else suggest `/plans <id>`), open
   blocking questions go in `waiting_on`, gitignored content is lifted into the mission; every task gets `plan` and
   `project`. Staged queueing (`ravenseat plan checkpoint`; with `offer.ask` ASK the user once): details step 0.
0b. **Shape first** (large requests without a plan entry): `ravenseat plan shape --tasks <n>`; unless "No question",
   ASK that ONE question (Shape it first, recommended / Smallest version first / Build it all now). Never argue with
   "all now". Details step 0b.
1. **Split by class:** K 90-120 min, D about 40 (at most 3 migrations), D+ 25-30 (never merged with other work), U
   about 60; keep K and D apart. 10 min or less: not in the queue, ASK "fix now (recommended) or batch queue?". Unsure
   value: ASK with a recommended value. Weights, batching, `own_track`, `content_min`: details step 1.
2. **One self-contained mission per track** in `<dataFolder>/mission/<id>.md` ("Read also" with exact paths, no globs
   or folders; tests red first; "Do NOT touch"). Details step 2.
3. **Map ownership with Grep/Glob, do not guess:** `owned_files`, `owner_db`, `shared_patch`, `migr_tens`, `reads` (a
   file in `owned_files` is never also in `reads`). Never leave `owned_files` empty for K, D or D+; never write "find
   the files and list them; ravenseat edit adds them"; never restate ownership in the mission. Details step 3.
4. **Project and feature (REQUIRED):** from `ravenseat projects` (or create one first); `"labels": ["visual"]` for
   visible UI. **4b.** `requires` when a cloud session lacks something. Details steps 4 and 4b.
5. **One JSON file** with Write, never a heredoc or redirect. `waiting_on` takes ONLY registered question ids; a new
   question needs every card field. The example and the types: details step 5.
5b. **Acceptance criteria:** 1-3 checkable ones, the check in brackets; the lint rules AC1-AC6: details step 5b.
6. **Add and check:** ONE `ravenseat add --file <file.json>` with every task and question, never one `add` per task;
   then `ravenseat show --project <pid>`. On error fix and retry.
7. **Report briefly:** the ids, project and feature, dependencies, owner questions with a recommendation. No commit.
8. **Investigations and proposals become plan entries:** `ravenseat plan new --file <json>`. Details step 8.
