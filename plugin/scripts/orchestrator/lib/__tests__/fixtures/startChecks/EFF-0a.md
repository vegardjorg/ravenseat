# EFF-0a: link every agent's cost to a task, and record the orchestrator's own cost

Source (data, read it first): plans/efficiency-metrics-2026-12-06.md, chapters 1, 3, 4 and 7 (phase 0). Owner 06.12:
"as recommended on cost tracking; priority 1 is getting the tracking in place".

## Why
From 01.12 to 06.12, 96 % of agent cost ($437.56 of $455.62) in times.jsonl has no task id: tracks started outside
the queue get their agent id as label (lib/costMeasures.js about :351 and :365, unknownSources :365-400), and the
time log has 0 `session` rows, because those are written by statusline.mjs (lib/eventRows.js sessionRow about :263)
and the status line is not configured, so orchestration overhead cannot be computed (costMeasures.js about :427).

## Build
1. Task id for every agent the orchestrator starts: check how hook-time / lib/timeCost.js taskIdFor (about :729) reads
   a task id from the agent's label or prompt. Make an agent started for a queue task always carry it (fill, start,
   resume, receive's reviewer lines, triage), including reviewers (`<id>` in the label) and fix rounds (`<id>-r<N>`).
   Agents with no task (researcher, Explore, the owner's own) stay unlinked and are counted as such, never guessed.
2. `ravenseat cost` and the statistics name the unlinked share and its top reasons in one line (reuse unknownSources).
3. Session rows: when the status line is not configured, `ravenseat doctor` gives one INFO row with the exact setting
   to add (and `setup --settings` offers it, if setup already offers settings); never change a user's settings
   without that offer. Check what statusline.mjs needs to mark the orchestrator session (`orchestrator: true`), so
   orchestration cost is net of its agents (eventStatistics.js about :156).
4. Tests red first: an agent started by fill/start/resume/receive gets a task-linked cost row; an unknown helper agent
   is counted as unlinked with a reason; doctor's row when the status line is missing.

Owned files: lib/timeCost.js, lib/costMeasures.js (only the unlinked-reason part), hook-time*.mjs, statusline.mjs,
lib/eventRows.js, the agent-line builders in cli/run.mjs / make-mission.mjs / receive, cli/doctor.mjs (one row), and
their tests. Do NOT touch lib/statisticsSections.js or the board UI (EFF-0b owns them). No new event types (phase 2).
Settings rule (wc-common style): friction note, justified default, a settings row if a new switch is added.
CHANGELOG one line per item. Targeted tests only through `ravenseat heavy -- npx vitest run --maxWorkers=2 <files>`
(at most about 20 files per call; FR-27).
