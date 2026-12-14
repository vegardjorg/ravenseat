# Autonomy baseline: orchestrator wakes and hand steps per merged task (PL-AUTONOMY-1 step 1)

Date: 2026-12-14. Task: GATE-AUTO-BASE. Plan: PL-AUTONOMY-1 (deterministic middle layer), step 1.
Purpose: a measured "before" number, so steps 2-6 (#1 auto-receive, #3 auto-defer-all-L, #7 triage import, #6 auto-wire,
#4 auto-fix-prep) can be judged by the same count after they ship.

Window: **2026-12-07T14:00:00Z to 2026-12-14T14:00:00Z** (exactly 7 days, 168 hours, end bound already past when
measured). The inputs and the result are frozen next to this report in `reports/autonomy-baseline-2026-12-14/`
(see "Frozen inputs").

## Main comparison figure

**Mechanical turns per merged task: 4.65** (1,361 mechanical turns / 293 merged tasks).

A mechanical turn is one woken by an agent hand-back, an agent notice or a background command notice: the wakes the
middle layer is meant to remove. Owner messages and pulse cron turns are left out of this figure on purpose: in this
week they were 45 % of all turns (two hotfix modes, several owner-away nights with a 5-minute pulse), so a calmer week
would look like a gain without any code change. The after-measurement compares this figure first.

| Measure | Value |
|---|---|
| **Mechanical turns / merged task** (main figure) | **4.65** |
| Mechanical wakes per merged task, attributed (turn names the task), median / p90 / mean | 5 / 21 / 8.52 |
| All turns / merged task (secondary: includes owner and pulse) | 8.52 (2,497 / 293) |
| All wakes per merged task, attributed, median / p90 / mean | 10 / 43 / 17.52 |
| All wakes per merged task, fractional (shared turn split 1/k), median / p90 / mean | 2.83 / 16.43 / 6.02 |
| Pulse cron turns per hour (reported apart) | 3.07 (515 in 168 h) |
| Owner turns per hour (reported apart) | 3.62 (608 in 168 h) |
| Hand steps per merged task (the transitions PL-AUTONOMY-1 targets), median / p90 / mean | 8 / 20 / 9.86 |
| Hours from first delivery to done, median / p90 | 1.7 / 15.1 |
| cache_read tokens in attributed turns, median per task | 41.3 M (shared turns counted for each task) |

The plan's figure "6-9 wakes per task" holds for all turns (8.52); the mechanical part is about half of it.

## What is measured and what is estimated

- **Measured (exact counts from the transcript):** the number of orchestrator turns and their cause (the `turnOrigin`
  field Claude Code writes on the first prompt of a turn), and the number of hand commands of each kind (textual
  matches in the main session's Bash/PowerShell tool calls).
- **Estimated (rules that can be argued):**
  - which task a turn belongs to (the task id appears in the turn, see "Counting rule" 3);
  - the delivery moment (the first hand-back carrying the task's RESULT line);
  - the fractional split of a turn that names several tasks (equal shares);
  - "merged" (a `merge <ID>` command, or `commits>0` in the stored result line).
- **Not counted:** steps the queue code did by itself (receive started by `pulse-check`'s sweep, batch merges
  that do not name the id, Edit calls that applied WIRE lines: only the WIRE item close commands and `wire(<ID>)`
  commits count). The hand-step counts are therefore a lower bound in that respect.

## Wakes by cause (all 2,497 turns, no double count)

| Cause | Turns | Share | Mechanical | Told apart by |
|---|---|---|---|---|
| Background command notice (receive, gates, merge run finishing) | 701 | 28 % | yes | `turnOrigin=task_notification` and `<summary>Background command ...` |
| Owner message | 608 | 24 % | no | `turnOrigin=human` (`origin.kind=human`) |
| Agent hand-back | 559 | 22 % | yes | `turnOrigin=peer` and the text holds `[Subagent hand-back]` |
| Pulse cron | 515 | 21 % | no | `turnOrigin=scheduled` (`wakeupSource=schedule_wakeup`, `scheduledTaskId`) |
| Agent notice (agent finished, no hand-back in the same turn) | 101 | 4 % | yes | `turnOrigin=task_notification` and `<summary>Agent "...` |
| Other peer message (SendMessage from an agent) | 9 | 0.4 % | no | `turnOrigin=peer` without the hand-back frame |
| Other notice | 4 | 0.2 % | no | `turnOrigin=task_notification`, neither summary form |

Finding on the "two wakes per finished agent" (plan section 1): in this week the agent's task notice mostly arrived
as a queued attachment inside the hand-back's own turn (about 1,790 queued task-notification attachments across the
transcripts, against about 100 turns of their own). So the double wake is mostly one turn. The larger mechanical
share is the **background command notice (28 %)**, the receive / wait / receive-again loop that #1 auto-receive targets.

Per merged task (attributed, a shared turn counts for every task it names), median / p90 / mean:

| Cause | median | p90 | mean |
|---|---|---|---|
| hand-back | 3 | 10 | 4.21 |
| background command notice | 2 | 12 | 3.85 |
| agent notice | 0 | 1 | 0.47 |
| pulse cron | 1 | 15 | 4.99 |
| owner message | 1 | 12 | 3.98 |
| other peer message | 0 | 0 | 0.03 |

By class (all attributed wakes, median): K 9 (n=213), D 15.5 (n=58), D+ 20 (n=8), U 10 (n=3).
Fractional median: K 2.44, other classes 4.6.

## Hand steps per merged task (all 293 merged tasks)

| Step | PL-AUTONOMY-1 transition | median | p90 | mean | total |
|---|---|---|---|---|---|
| `receive <ID>` | #1 | 1 | 4 | 1.81 | 529 |
| `triage <ID> --verdict` (triage record) | #7 | 0 | 2 | 0.66 | 193 |
| `review-item <ID> --defer-all-L` | #3 | 0 | 1 | 0.56 | 163 |
| `review-item <ID>` other (close, reject, defer one item; read-only views left out) | (#3 partly) | 1 | 6 | 2.24 | 656 |
| `wiring <ID> W<n>` + `wire(<ID>)` commits (WIRE apply) | #6 | 0 | 6 | 1.73 | 506 |
| `merge <ID> --resume` | (merge path) | 0 | 1 | 0.34 | 100 |
| `merge <ID>` other | (merge path) | 1 | 3 | 1.31 | 385 |
| `resume <ID>` (fix round) | #4 | 0 | 2 | 0.55 | 161 |
| `fill` that prepared this task (FILLED row names it) | (start path) | 1 | 1 | 0.67 | 195 |
| **total** | | **8** | **20** | **9.86** | **2,888** |

Eight merged tasks had no counted hand step and 42 had no counted `receive` (batch merges and sweep-started receives;
see "Not counted").

## The 5 worst tasks

By fractional wakes (shared turns split, the fairest per-task number):

| Task | Class | Fractional wakes | Attributed wakes | Mechanical (attributed) | Hours delivery to done |
|---|---|---|---|---|---|
| EVIDENCE-LOCK-1 | D | 44.67 | 60 | 20 | 2.2 |
| GUARD-ARGV | D | 41.14 | 115 | 28 | 10.3 |
| BM-AUDIT-1 | D | 40.74 | 74 | 32 | 12.7 |
| AUTO-BATCH | D | 36.17 | 60 | 20 | 3.3 |
| TRACK-ENDQ-1 | K | 35.48 | 55 | 43 | 2.9 |

By attributed wakes: GUARD-ARGV 115 (pulse cron 72, hand-back 16, owner 15, background notice 11), AUTO-2 95 (hand-back
32, pulse cron 25, owner 20; 6 fix rounds), GUARD-MSG-1 93 (pulse cron 34, owner 30, hand-back 22), AG-INT-1b 90
(pulse cron 58, hand-back 16, owner 12), JAM-3b 79 (owner 30, pulse cron 21, hand-back 17).

By hand steps: PERM-2 47 (31 review-item closes, 8 WIRE), EVIDENCE-LOCK-1 32 (23 review-item closes, 3 fix rounds),
REVIEW-HOLD-1 31 (22 WIRE items closed one call each), PRECHECK-GUARDS-1 30 (16 review-item closes), REVIEW-PRE-1 30
(22 review-item closes).

Reading: the worst tasks by wakes are long D tasks with several fix rounds that sat through night pulses; the worst
by hand steps are tasks with many review items or many WIRE lines, each closed by its own command.

## Transcript files

Claude Code project folder `~/.claude/projects/c--prosjekter-claude-cowie-qeue/`:

| File | Span | Role |
|---|---|---|
| `f5e1ce94-af39-4a6e-b567-32c0a04a108a.jsonl` | 2026-12-06T14:34Z to 2026-12-12T03:30Z | orchestrator (title "Ravenseat") |
| `cabab962-ee78-4d88-b8ba-c00313cbd914.jsonl` | 2026-12-12T04:12Z to live | orchestrator (title "Ravenseat") |

Left out: `57f915ed-b6b1-4dbb-9b7a-d80801795496.jsonl` (2026-12-10, an architecture review session, not the
orchestrator: 28 turns by the turn rule below, that is 28 distinct `turnPromptId` values on entries with
`turnOrigin`). Older files end before the window. Only main-chain entries (`isSidechain` false) are read; subagent
transcripts in the session folders are not.

## Frozen inputs (`reports/autonomy-baseline-2026-12-14/`)

| File | What |
|---|---|
| `queue.json`, `queue-archive.json` | trimmed snapshot (id, status, class, done, result.commits) of the done tasks in the window, taken from `scripts/.queue/` on 2026-12-14 at about 14:55Z with `snapshot.mjs` |
| `baseline.mjs` | the counting script (read only) |
| `summary.mjs` | medians, p90, worst 5 and the main figure from `out.json` |
| `snapshot.mjs` | writes the trimmed snapshot |
| `out.json` | the result of `baseline.mjs` on the frozen inputs (every number in this report comes from it) |

Run (from the transcript folder above, read only). A second run on the same transcripts and the frozen snapshot gave a
byte-identical `out.json` before commit (a checkout may turn LF into CRLF; compare with `git diff --no-index` or
ignoring line endings). The committed `out.json` is the lasting record of this baseline: a rerun works only while the
two transcripts exist, and Claude Code removes old transcripts after `cleanupPeriodDays` (30 days by default).

```
node <repo>/reports/autonomy-baseline-2026-12-14/baseline.mjs 2026-12-07T14:00:00Z 2026-12-14T14:00:00Z <repo>/reports/autonomy-baseline-2026-12-14 f5e1ce94-af39-4a6e-b567-32c0a04a108a.jsonl cabab962-ee78-4d88-b8ba-c00313cbd914.jsonl > out.json
node <repo>/reports/autonomy-baseline-2026-12-14/summary.mjs out.json
```

## Counting rule (so a second run gives the same numbers)

1. **Window:** entries with `timestamp` from 2026-12-07T14:00:00Z to 2026-12-14T14:00:00Z. Both bounds are in the past;
   entries before the end bound do not change when the live transcript grows.
2. **Turn (wake):** a main-chain `user` entry that has `turnOrigin`, is not `isCompactSummary`, and has a
   `turnPromptId` different from the current turn. Everything after it (more prompts in the same turn, queued_command
   attachments, assistant text and tool calls) belongs to that turn until the next turn starts. Cause: from
   `turnOrigin`, split as in the cause table. Mechanical = hand-back, agent notice, background command notice.
3. **Attribution:** a turn belongs to a task when the task id appears as a whole token (a round suffix `-r<n>` counts,
   `<ID>b` or `<ID>-2` do not) in the turn's prompts, queued attachments, assistant text or tool inputs. Pattern
   arguments of `grep`/`rg` are removed first (the pulse-check filters list ids they hide). Tool results are not read.
4. **Delivery:** the first turn whose text holds `RESULT status=<x> branch=queue/<ID>`; else the first agent notice
   `<summary>Agent "Track <ID>`. Wakes are counted from that turn to the task's `done` time. 11 merged tasks had no
   delivery in the window and are left out of the wake numbers (CHANGELOG-FRAG-1, GATE-FASTLANE-1, BATCH-QUICK-1,
   DEFER-MERGE-1, HOOK-READ-1, TC-CONFIG-1, WT-VITEST-1, HEAVY-CI-1, LOG-FULL-1, GATE-RPC-1, EFF-0a).
5. **Fractional:** a turn attributed to k tasks inside their delivery-to-done windows gives each 1/k.
6. **Hand steps:** matches of `(ravenseat|queue.mjs) <sub> [args] <ID>` in the main session's Bash/PowerShell
   commands over the whole window (triage and fill happen before delivery). A shell loop
   `for v in A B C; do ... $v ...; done` is expanded once per listed id. `review-item` calls with `--list`, `--map`,
   `--help` or `--json` are read-only and not counted. `fill` counts a fill call whose output has the row
   `<ID>  subagent_type=...`. WIRE counts `wiring <ID> ...` calls plus `git commit` calls holding `wire(<ID>)`.
7. **Merged:** `done` in the window and (a `merge <ID>` command, or `result.commits > 0`). 360 tasks were done in the
   window, 293 counted as merged, 282 of them with a delivery seen.

## Limits of this baseline

- The week was not a normal week: two hotfix modes (12.12 and 13.12), several owner-away nights with a 5-minute
  pulse cron, and a scope change. That is why the main figure leaves owner and pulse turns out.
- Attributed wakes double-count shared turns (sum 4,941 against 2,497 real turns); the fractional number does not.
- "Window wakes" (all turns between a task's delivery and done, median 31, p90 207) are in `out.json` but are not a
  per-task cost: tasks run in parallel, so the same turns fall in many windows.
- A retried command (the same `receive` or `review-item` run again after a failure or a timeout) counts as a second
  hand step. That is deliberate for `receive` (the retry loop is what #1 removes) but makes `review-item` slightly
  high where a call failed and was repeated.
- Tasks done early in the window lose the steps they had before the window start (triage, fill, first receive), and
  tasks delivered before it lose their wakes. **The after-run must use the same window length (7 days) and the same
  position relative to the change** (a full 7 days that start after the change is merged), or the edge effects differ.
- The hand-step counts miss steps done by queue code and WIRE Edit calls (see "Not counted").
