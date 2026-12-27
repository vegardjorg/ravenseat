---
name: pick
description: Pick a task from the work queue (`ravenseat`) and do it yourself in this session, following the same protocol as a queue track. Use when the user types "/pick" (suggestions for what can be picked now) or "/pick <id>" (take exactly that task), or says "pick a task", "what can I take myself", "give me something visual from the queue" or "keep the agents out of src/auth until tomorrow".
---

# /pick: do a queue task yourself

Argument: **$ARGUMENTS** (empty = suggestions; an id = pick it; "visual" = suggestions with visible UI).
The protocol is the same as for queue tracks (`${CLAUDE_PLUGIN_ROOT}/skills/parallel-wave/SKILL.md`). The queue lives in the main
tree's `<dataFolder>/queue.json`: touch it only through `ravenseat`.
`<dataFolder>` is the `dataFolder` in `queue.config.json`, default `scripts/.queue`.

## Without id: suggest

1. `ravenseat pickable` (add `--label visual`, `--project <pid>` or `--max-min N` when the
   owner mentions it). A row marked as uncommitted in the main tree means another session works in one of the files.
2. Present 5 to 8 suggestions: id, project and feature, class, estimate in minutes, and one sentence on what the owner
   gets. Ask which one to pick.

## An area: the owner works there without a task

"I work in src/auth until tomorrow": `ravenseat pick --area "src/auth/**" --until tomorrow` (no `--until`: the end of
today), and show the answer. Ready tasks there wait, started ones go on. It ends by itself; sooner: `ravenseat release <area id>`.
Only on the owner's word, never to hold tasks back on your own judgment.

## With id: pick and do the task

0. **Check work outside the queue first:** `ravenseat external --id <id>`. If a commit outside the queue mentions the id,
   the task may already be done: ask the owner with the commit (sha and subject) and a recommendation from its diff
   (done → `ravenseat external accept <id> <sha>`, closes the task; not done → pick it as below).
1. **Pick:** `ravenseat pick <id> --by "<session name>"`. It warns when the owned files changed outside the queue
   (read the diff before building), refuses on open dependencies, owner questions or ownership collisions (`--force`
   only with the owner's yes), and assigns the branch `queue/<id>`.
   A task for another client (codex, antigravity) is a hand run in that client: `pick` makes the worktree and the
   mission and runs `prepare-track` itself, then prints one step. Skip steps 2 to 5: give the owner that step as it is
   (never a `ravenseat` command, which their own terminal does not have), and go to step 6 when the report is saved.
   If `pick` names a branch that is not at the base or a failed step, tell the owner; do not remove the work yourself.
2. **Own worktree:** stand on the base branch in the main tree first (the worktree starts from HEAD). Small tasks:
   `EnterWorktree` and do the work in this session. Large tasks (D+, or over about 60 min): start a `track` agent
   (`isolation: worktree`) with the usual short prompt; this session becomes the orchestrator for that one task.
3. **Prepare:** `ravenseat prepare-track <id> --branch queue/<id> --scratchpad
   "<scratchpad root>"` from the worktree. `READY …` = go on; `DENIES …` = stop and tell.
4. **The mission:** `ravenseat trackFile <id> --out <dir>/queue-track.md`, `ravenseat make-queue-common --out
   <dir>/queue-common.md` and `ravenseat make-mission --common <dir>/queue-common.md --track
   <dir>/queue-track.md --head <HEAD>`. `prompt-<id>.md` is binding.
5. **The work:** shared protocol (ownership, tests red first). Gates as in the mission: `ravenseat gates --precheck`
   and the targeted tests in the worktree, never `--quick` or `--full` there (receive runs the quick gate on the
   delivered tip; the full gate runs at merge and before a push). Commit only on `queue/<id>` with
   `git commit -- <files>`.
6. **Finish.** `ravenseat deliver <id>` (`picked` → `review`). `ravenseat orchestrator` says whether an orchestrator
   is active.
   - **Orchestrator active:** it receives, reviews and merges.
   - **No orchestrator:** do its steps for this one task from the main tree on the base branch:
     `ravenseat receive <id>` (start the reviewers it prints: K/U none, D one, D+ two), then `ravenseat merge <id>` in
     the foreground. Never a hand `merge-track` or `git merge`, and never `set <id> done` by hand.
7. **Never `git push`** unless the owner says "push"; then `ravenseat push-check` first (push mode `threshold` is for the
   orchestrator's batches, not for a picked task).

Changed your mind: `ravenseat release <id>` (the branch is kept; it warns if the branch has commits). A picked task is never
released automatically; after 72 h without commits it shows as "stale".

## Visual tasks (label `visual`)

End with a short list for the owner of what to look at: screen and how to get there, what changed, what to check
(light and dark mode, phone and desktop). A merged visual task gets `qa_status: waiting`; only the owner runs
`qa ok <id>` / `qa deviation <id> "<text>"`.
