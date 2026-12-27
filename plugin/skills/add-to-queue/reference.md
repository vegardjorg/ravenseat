# /add-to-queue reference: every step in full

The add-to-queue skill (`skills/add-to-queue/SKILL.md`) keeps a short core because Claude Code re-attaches a used
skill's body after every compaction; this file holds every step, read once when the skill runs. `<plugin root>` is the
folder the skill names as `${CLAUDE_PLUGIN_ROOT}`; what goes in is in the skill call (if empty, ask what to add, or use
the tasks the user described in the conversation).

You only ADD work. Do not build (one exception: "Fix it now" below), do not start agents, do not run
`ravenseat start`/`set`; the orchestrator does that.
`<dataFolder>` is the `dataFolder` in `queue.config.json`, default `scripts/.queue`.

**Details:** `<plugin root>/docs/queue/skill-add-details.md` has the full text of each step below, under the
same number and bold title. Read only the step you are on, when it comes up (Grep the title, Read with
`offset`/`limit`). Background: `<plugin root>/skills/parallel-wave/SKILL.md` and
`<plugin root>/docs/queue.md`.

**Fix it now (both modes):** no question and no task when ALL of this holds: the user asked for it, 10 min or less, one
place, the fix is known, easy to undo, no active task owns the file, not a protected path. The main session makes the
change, runs the check that covers it, commits with a pathspec (`Refs: #<n>` for a named issue) and answers in three
lines: what changed, what was checked, the commit. Otherwise, or when an agent proposed it, the rules below apply.

**Lite mode:** run `ravenseat mode` first. On `lite` skip steps 0 to 5: what "Fix it now" does not cover gets one
`ravenseat add "<title>" --mission "<what, why, where, how to check it>"` per thing (`--files`, `--depends`, `--priority` only when known); a task that needs the
owner first waits on a registered question with every card field (the `add --json` form: details "Lite mode"). Do
step 0b for more than a few things, then step 7.

0. **Plan entry as input:** `ravenseat plan get <id> --json`; maturity `ready` (else suggest `/plans <id>`), open
   blocking questions go in `waiting_on`, gitignored content is lifted into the mission; every task gets `plan` and
   `project`. Staged queueing (`ravenseat plan checkpoint`; with `offer.ask` ASK the user once): details step 0.
0b. **Shape first** (large requests without a plan entry): `ravenseat plan shape --tasks <n>`; unless "No question",
   ASK that ONE question (Shape it first, recommended / Smallest version first / Build it all now). Never argue with
   "all now". Details step 0b.
1. **Split by class:** K 90-120 min, D about 40 (at most 3 migrations), D+ 25-30 (never merged with other work), U
   about 60; keep K and D apart. 10 min or less: not in the queue: "Fix it now" above, and only when a
   point does not hold ASK "fix now (recommended) or batch queue?". Unsure value: ASK with a recommended value. Weights, batching, `own_track`, `content_min`: details step 1.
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
