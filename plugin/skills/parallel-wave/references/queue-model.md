# The queue: commands, tasks, classes, limits, projects

Part of the `parallel-wave` skill. Read it when you add, edit, size or limit tasks, or work with projects, picked
tasks, visual QA or the board.

## Commands

Tool: `ravenseat …` (pure logic in `scripts/orchestrator/lib/`). The queue lives in `<dataFolder>/queue.json` in the
MAIN tree (gitignored) and survives compaction and new sessions. Read it with `ravenseat show` (short by default).
Main commands: `init`, `add --file|--json`, `show`, `next`, `start <id>`, `set <id> <status>`, `edit <id>`,
`resolve <question> [--answer "…"]`, `resolutions`, `question`, `wait`, `state` (exit 3 = empty), `fill`, `receive`,
`merge`, `cost`, `batch`, `projects`, `pick`, `deliver`, `release`, `qa`, `external`, `orchestrator`, `plan …`. Full
reference: `${CLAUDE_PLUGIN_ROOT}/docs/queue.md`.

## A task

A task has id, title, domain, class (K 1.0, D 1.3, D+ 1.8, U 0.6), `mission` (path to a self-contained track
description or the text itself), `value` 1-10, `content_min`, `depends_on` (other tasks), `waiting_on` (registered
owner questions), `owned_files` (paths, or folders ending in "/"), `owner_db`, `project`, `feature`, `labels`,
`plan` (plan entry). Priority = value per estimated minute, with a bonus for tasks that unlock others and a small age
bonus; `priority_bonus` overrides.

## Classes and sizes

K (client/UI/ordinary code) 90-120 min of content; D (database/RPC/contract changes) about 40; D+ (new tables,
retention, unauthenticated endpoints, shared-function patches) 25-30, never merged with other work; U (investigation)
about 60. Fixed overhead per track is large (see `${CLAUDE_PLUGIN_ROOT}/docs/orchestration.md`), so small tasks go in the batch queue
(`"batched": true`) and the pulse and `fill` pack them into right-sized tracks (`ravenseat batch pack` does it earlier).

## Limits

`ravenseat limit` shows and sets `maxConcurrent`, `maxDPlus`, `maxPerDomain`, `dailyBudget`, `nightRun`,
`nightWindow`, `parallelThreshold`. One owner per file and DB function. Change limits only on the owner's word.

## Projects, picking and visual QA

- **Projects:** the register `projects` in `queue.json` (`title`, `plan`, `prefixes`, `pause`, `priority_bonus`,
  `area`). A task belongs to its explicit `project`, otherwise to the project with the longest matching id prefix.
  `ravenseat projects` reports per project. Pause and priority only on the owner's word.
- **Picked tasks** (skill `pick`): a person or session does the task. It owns its files, is never started, merged or
  released by the orchestrator, and arrives as `review` after `ravenseat deliver <id>`.
- **Visual QA:** tasks with the label `visual` get `qa_status: waiting` when finished. `ravenseat qa` lists them; only
  the owner decides (`qa ok`, `qa deviation <id> "<text>"`, which creates `<id>-QA<n>`). Each entry carries evidence
  (`EVIDENCE <type>[=<ref>]` in the track's `track-result.md`, stored by `receive`, or
  `ravenseat qa evidence <id> <type>[=<ref>]`); `ravenseat qa auto --run` closes the entries whose evidence type is
  automatic (default `test`) when `qa.autoCommand` is green.
- **The board:** `ravenseat board` (local, 127.0.0.1, link with a key) shows the queue as kanban, statistics,
  dependencies, plans and "Waiting on you". It writes only through `ravenseat`. See `${CLAUDE_PLUGIN_ROOT}/docs/board.md`.
