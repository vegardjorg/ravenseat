# Add to the work queue: the details

The full text of the add-to-queue skill (`${CLAUDE_PLUGIN_ROOT}/skills/add-to-queue/SKILL.md`). The skill keeps a short
core, because Claude Code puts the body of every skill used in a session back after each compaction. Read only the
step the core names, when that step comes up (Grep for the step's bold title, then Read with `offset`/`limit`).

## Introduction

What goes in: **$ARGUMENTS** (if empty, ask what to add, or use the tasks the user described in the conversation).

You only ADD work. Do not build (one exception: "Fix it now" below), do not start agents, do not run
`ravenseat start`/`set`; the orchestrator does that.
Background: `${CLAUDE_PLUGIN_ROOT}/skills/parallel-wave/SKILL.md` and `${CLAUDE_PLUGIN_ROOT}/docs/queue.md`.
`<dataFolder>` is the `dataFolder` in `queue.config.json`, default `scripts/.queue`.

**Fix it now (a typo, one line; both modes):** the main session makes the change itself, with no question and no task,
when ALL of this holds: the user asked for it, it takes 10 minutes or less, it is in one place, the fix is already known,
it is easy to undo, no active task owns the file (`ravenseat show`), and it is not a protected path (`protectedPaths`).
Run the check that covers it, commit with a pathspec (`Refs: #<n>` in the message if the user named an issue), and answer
in three lines: what changed, what was checked, the commit. If the cause must be found first, one of the points does not
hold, or an agent proposed the task, the rules below apply.

**Lite mode:** run `ravenseat mode` first. If it says `lite`, skip steps 0 to 5. A change that meets every point of "Fix
it now" is fixed in the session, not added. For everything else, add one task per thing the user asked for
with `ravenseat add "<short title>" --mission "<self-contained mission: what, why, where, how to check it>"` (add
`--files <paths>` when you know the files it owns (`add` warns when there are none; folders end in "/"), `--depends <ids>` when it must wait for other tasks, `--priority 1-10`
only when the user gave a priority). No class,
size, value, project, feature, splitting or packing; ids, class K and the defaults come by themselves, and nothing
is refused for being small. A task that needs the owner's decision first still waits on a registered question: use
`ravenseat add --json '{"tasks":[{"title":"…","mission":"…","waiting_on":["Q-1"]}],"question":{"Q-1":{"type":"question","text":"…","category":"product","context":"<what it is about and why it came up now>","if_yes":"<what happens if the recommendation is followed>","if_no":"<what happens otherwise>","recommendation":"…"}}}'`
(the category is one of the keys in `ask-catalog/categories.json`; a new question without the card fields is refused).
Before adding, do step 0b when there are more than a few things. Then do step 7.

0. **Plan entry as input.** If the argument is a plan entry (`PL-…`), or the work belongs to one
   (`ravenseat plan show --search "…"`), fetch it with `ravenseat plan get <id> --json` and check:
   maturity `ready` (otherwise say what is missing and suggest `/plans <id>` first), no open blocking owner questions
   (otherwise tasks that must wait get them in `waiting_on`), and that content only found in gitignored notes is lifted
   into the mission (worktree agents cannot see gitignored files). Every task gets `"plan": "<entry-id>"` and `project`
   from the entry. `add` refuses an unknown entry, and the entry becomes `in-queue` by itself.
   **Staged queueing:** run `ravenseat plan checkpoint --plan <id> --json`. `offer.offer` false: add as usual. With
   `offer.ask` true, ask the user once: stage it (recommended) or all now. With `always`, stage without asking. To stage: pick
   stage 1 (1-2 tasks, the riskiest assumption first, `risk_first` set), run
   `ravenseat plan checkpoint --plan <id> --stage <stage-1 ids> --success "<the plan's success measure>" --json`, put
   its `checkpoint.question` under its `checkpoint.id` in the add file's `question`, and give every other task
   `"waiting_on": ["<checkpoint.id>"]`. The question stays hidden until stage 1 is done.
0b. **Shape first (large requests only).** When the work has no plan entry, count the tasks the split would give and run
   `ravenseat plan shape --tasks <n>` (add `--zones <ids>` for accepted catalog zones the work touches). "No question":
   go on as asked. Otherwise ask the user that ONE question with its three answers, shaping marked recommended:
   - **Shape it first:** ask up to three short questions (who has the problem, what does done look like, what is
     out), write a one-page note (the plugin's `docs/decision-note.md` headings) and register it with `plan new` (step 8).
     Add tasks only when the user says go.
   - **Smallest version first:** stage 1 is a thin slice (1-2 tasks, `risk_first` set), every task with
     `"shaped": "smallest"`. Run `ravenseat plan checkpoint --smallest --stage <stage-1 ids> --json`; with a
     `checkpoint`, add the rest now with `"waiting_on": ["<checkpoint.id>"]` and the question in the add file (it
     opens when stage 1 is done). With `checkpoint: null` (`plans.checkpoint` `off`), add only stage 1 and register
     the rest as a plan entry to queue later.
   - **Build it all now:** add as usual, every task with `"shaped": "skipped"`. Never argue; this is a fine answer.
   The question never stops work.
   **One large new feature the count did not catch** ("No question", no plan entry): before you make tasks, offer once,
   in one sentence, a short assessment with the headings of the plugin's `docs/decision-note.md`. "No, add it" is enough
   to skip it: add as usual and do not offer again. Never offer it for small or clear work, or when the question above
   was asked.
1. **Split into tracks of the right size per class** (fixed overhead is a large share of a small track):
   - **K** (client/UI/ordinary code), weight 1.0: **90-120 min of content**. No K under about 30 min alone; pack it
     with related K work in the same project/feature. Split only if the track would pass about 250k context.
   - **D** (database/RPC/contract changes), weight 1.3: **about 40 min** (30-50), at most 3 migrations.
   - **D+** (new tables, retention/anonymisation, unauthenticated endpoints, patching a shared function), weight 1.8:
     **25-30 min**, one function family. Never merged with other work.
   - **U** (investigation), weight 0.6: about 60 min.
   - Keep apart: K and D; tasks with different owner questions; unrelated hotspot files. Parallelism before cohesion.
   - **Small-task guard (`add` enforces it):** 10 min or less: not in the queue. Fix it in the session
     when every point of "Fix it now" (Introduction) holds; otherwise ask the owner "fix now (recommended) or batch
     queue?". Over 10 min but under the lower target for the class, at any
     value: batch queue (`"batched": true`). Unsure value: ask with a recommended value. Deliberate own track:
     `"own_track": "<reason>"`. Not for D+, for tasks others depend on, or for tasks with open owner questions.
   - **Too large (`add` says so, never refuses):** over the upper target for the class (K 120, D 50, D+ 30, U 75), or
     7 owned files or more: split it.
   - **Warnings:** `add` gives one line per task, the files to add first. `ravenseat add --warnings <id>` prints each in full.
   `content_min` = the time the content would take as a K track (estimate = content_min × weight).
2. **Write one self-contained track description per track** to `<dataFolder>/mission/<id>.md`: what and why, "Read
   also" (exact repo-relative paths, one per line, with `:line`, `:a-b` or `§ N` when only part matters; no globs or
   folders: the mission starts with these as a read-in-one-turn list), numbered content, tests (red first), review
   needs and "Do NOT touch".
3. **Map ownership with Grep/Glob, do not guess:** `owned_files` (exact paths, or folders ending in "/"), `owner_db`
   (functions created or redefined), `shared_patch` (shared functions patched), `migr_tens` (0 without migrations).
   Then `reads`: the files the task builds on but does not change. Grep for the imports and calls of what the task
   uses (the modules it imports, the functions and types it calls, the config it reads) and list those files, or a
   folder with "/". A file in `owned_files` is never also in `reads`. Leave out what everything uses (a shared
   utility nobody changes): `reads` makes the task wait while another task changes the file.
   **Never leave `owned_files` empty for a K, D or D+ task** (`add` warns): after the start a track adds what
   it finds it needs one by one (`ravenseat edit <id> --add-files a,b`: files only, not a hotspot, not owned by another
   active task; secrets, settings, CI, migrations, package files and tool setup wait for the owner), and the merge stops on every protected path the branch changes that the task does not own. So never write
   "find the files and list them; ravenseat edit adds them" in a mission: list the expected files or folders now
   ("folder/" allowed), and check the protected paths `add` names: its line keeps them out of the ready edit command.
   **One ownership source: the field.** Do not restate ownership in the mission ("Owned files: ..., and their tests"):
   the track gets only `owned_files`, and `add` warns (or refuses, `planChecks.ownershipProse`) on a statement that
   names a path the field lacks or words that are no path.
4. **Project and feature (REQUIRED):** every task gets `project` (from `ravenseat projects`) and `feature` (a short
   name the owner recognises). Tasks with visible UI get `"labels": ["visual"]`. Unsure of the project:
   `ravenseat classify --file <in.json>`. No fitting project: create one first:
   `ravenseat project <pid> --title "<clear title>" --prefix <PREFIX>- [--plan docs/<plan>.md] [--area <oid>]`.
4b. **Cloud or local:** set `requires` (list) when the task needs something a cloud session lacks: `db`, `web`,
   `local-files`, `unit`. Class D/D+ and DB ownership keep a task local anyway.
5. **Make one JSON file** (e.g. `<dataFolder>/mission/<prefix>-in.json`) with Write, as are the missions in step 2
   (never a heredoc or redirect: "Shell shape" in the queue skill):
   ```json
   { "tasks": [{ "id": "EX-1a", "title": "short title", "domain": "web",
       "project": "example", "feature": "Login page", "labels": ["visual"],
       "class": "K", "mission": "<dataFolder>/mission/EX-1a.md", "value": 7, "content_min": 90,
       "migr_tens": 0, "depends_on": [], "waiting_on": ["Q-EX-1"], "owned_files": ["src/login/"], "reads": ["src/api/session.ts"],
       "owner_db": [], "shared_patch": [], "requires": [], "plan": "PL-EX-1", "source": "docs/plan.md § 3",
       "added_by": "<session>" }],
     "question": { "Q-EX-1": { "type": "question", "text": "The question, clear for the owner",
       "category": "product", "context": "What it is about and why it came up now",
       "if_yes": "What happens if the recommendation is followed", "if_no": "What happens otherwise",
       "recommendation": "…", "source": "docs/plan.md § 3" } } }
   ```
   `id`: unique, letters/digits/"."/"_"/"-". `waiting_on` takes ONLY registered question ids (with text and type,
   from before or in the same file); `add` and `edit` refuse anything else, and the whole file stops. Types:
   `question`, `condition`, `lawyer`, `owner-task`. When the owner answers (`ravenseat resolve <id> --answer "…"`), every
   waiting task gets the answer appended to its mission.
5b. **Acceptance criteria:** a task with user-visible behaviour gets 1-3 short, checkable criteria
   (`"acceptance": ["..."]` in the file, or `ravenseat add ... --accept "..."`); they are locked once the task starts.
   End each with its check in brackets: `(test)`, `(test: <file>)`, `(cmd: <command>)`, `(screenshot: <route>)` or
   `(manual: <what>)`. `add` lints them and warns (never refuses) with the rule id: AC1 a vague word ("works",
   "covers") with no number or check, AC2 no check in brackets, AC3 4 or more things in one line (split it), AC4 a bug
   fix with no red-first and no negative case, AC5 security-touching work (token, auth, access, secret, session,
   tenant, or D+) with no criterion that says what is refused, AC6 a `visual` task with no empty, loading and error
   states (or `states: n/a (<why>)`). A K task that is visual, touches security or is over 60 minutes needs criteria.
6. **Add and check:** `ravenseat add --file <file.json>` and `ravenseat show --project <pid>`.
   `add` rejects the whole file on error: fix and retry. One intake is ONE `add --file` with every task and question
   in it, never one `add` per task: with `--by owner` (the owner asked for the intake in this conversation) that is
   one permission dialog for the owner, not one per task.
7. **Report briefly:** the ids added, project and feature, dependencies, and owner questions (with recommendation).
   No commit needed: `<dataFolder>/` is gitignored.
8. **Investigations and proposals become plan entries:** if it is an idea or proposal not ready to build, register it
   with `ravenseat plan new --file <json>` (`"priority": "owner"`, `"maturity": "idea"`, `"priority_set_by": "agent"`, a
   reason, and a linked owner question). Mention the entry id in the report.
