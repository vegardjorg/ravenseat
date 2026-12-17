# Flow audit 1: where orchestrator turns still go per accepted task (FLOW-AUDIT-1, 2026-12-16)

A one-off analysis of the orchestrator transcript, with no new infrastructure. It follows sampled tasks from start to
merge, puts every orchestrator call into one of eight groups, and names the three largest remaining cost drivers as
input for the next follow-up tasks. The earlier baseline is `reports/autonomy-baseline-2026-12-14.md` (the week up to
14.12). This audit covers the days after it.

All times in this report are UTC (`Z`). Local time on this machine is UTC+1, so 18:58Z is 19:58 local.

## Summary

| Measure | Whole window (12.12 04:12Z to 16.12 18:58Z) | After `autonomy.transitions safe` (16.12 10:28Z to 18:58Z) |
|---|---|---|
| Merged (accepted) tasks | 233 | 49 |
| Orchestrator turns | 2,726 | 258 |
| **Turns per accepted task** | **11.7** | **5.3** |
| Mechanical turns per accepted task (hand-back, agent notice, background notice) | 8.0 (1,864) | 3.8 (185) |
| Orchestrator tool calls per accepted task | 54 (12,570) | 28 (1,372) |
| **First-pass delivery rate** (no fix round, no red quick gate, no `resume --reason fix`) | **56 %** (131/233) | **67 %** (33/49) |
| First pass counted only as "no fix-round attempt" | 82 % (190/233) | 86 % (42/49) |

Per sampled task, from start to merge. A turn counts for every task it names. "Fractional" splits a shared turn equally
between the tasks it names.

| Sample | n | Turns median / mean | Fractional turns median / mean | Calls median / mean | Context tokens per task, median (fractional) |
|---|---|---|---|---|---|
| Ordinary K, no fix round | 20 | 4 / 4.65 | 1.87 / 2.11 | 10 / 10.8 | 1.4 M |
| K with a fix round | 10 | 18 / 16.0 | 7.85 / 8.49 | 30 / 31.2 | 4.6 M |
| Combined KS tasks | 6 | 20 / 24.7 | 8.04 / 9.58 | 39 / 44.8 | 4.4 M |

A fix round costs about four times the turns of a clean K task. A combined KS task costs about the same as a fix-round
task, because 4 of the 6 KS tasks also had one.

**The three largest remaining cost drivers** (details and evidence below):

1. **The receive loop is still done by hand.** The finish notice wakes the orchestrator before the pulse, so it runs
   `receive`, then `receive --wait` in the background, then greps the background output. This is 28 % of the calls in
   the sample and 19 % after the switch. The auto-receive ran 5 times for 47 eligible deliveries.
2. **Merge and wiring are done by hand.** `merge`, WIRE apply and close, wiring commits, park and continue around the
   merge lock, and merge lock collisions: 14 % of the calls in the sample (13 % without the 11 failed merges and lock
   collisions, which the Method classes as workflow errors), 9 % after the switch. Over the whole window
   that is 2.5 `merge` calls per merged task.
3. **Review bookkeeping takes one call per finding.** Closing or deferring each finding with its own `review-item`
   call, and copying triage verdicts: 9 to 10 % of the calls in the sample, 7 % after the switch. Reviewer spawns are not
   counted here: the Method classes them as needed client operation. This is a narrow third place. After the switch
   it is level with all workflow errors together (97 against 91 calls), but those have many separate causes.

**Manual before automatic: yes, and it comes mainly from the finish notice.** Of the 68 hand `receive <id>` calls
after the switch, 50 ran in a turn woken by the agent's hand-back and 2 in a turn woken by an agent notice. The median
was 6.6 minutes before the next pulse would have taken them. See "Manual before automatic" below.

## Method

- **Transcript:** the main orchestrator session `cabab962-…` (12.12 04:12Z to 16.12 18:58Z; 351 MB, main thread only,
  `isSidechain` false). A turn is a distinct `turnPromptId`. Its cause comes from `turnOrigin` and the first prompt
  text: `human` = owner, `peer` with `[Subagent hand-back]` = hand-back, `task_notification` = agent notice (an agent
  task id) or background notice (a background shell id), and the cron prompt = pulse.
- **Tasks:** `scripts/.queue/queue.json` together with `queue-archive.json` (895 tasks). Accepted means status `done`
  with a merge commit, started and done inside the window: 233 tasks. Fix rounds come from track attempts with
  `round > 0`, red quick gates from `times.jsonl` (`event:gate`, `kind:quick`, `ok:false`), and `resume <id> --reason
  fix` or a "Fix round" SendMessage in the transcript.
- **Attribution:** a call belongs to a task when its command names the task id. It also belongs to the task when it
  names the agent id, the background shell id or the receive run id that an earlier call for the task produced. These
  are followed through the results "agentId:", "background with ID:" and `receive-…`. In the window, 64 % of all calls
  (8,007 of 12,570) name an accepted task. The rest are hotfix work outside the queue, owner talks, planning and
  repository edits.
- **Sample:** the most recent tasks done in the window. 20 ordinary K tasks without a fix round, 10 K tasks with a
  fix round, and the 6 most recent KS tasks (797 calls).
- **Classes:** a rule per call, in this order:

| Group | Rule (short) |
|---|---|
| needless repeat | the same command was refused within the last 20 calls, and is refused again |
| workflow error | refused by a hook (OWNER FIRST / OWNER ACK and other hook errors), a wrong command shape (unknown command or flag, usage line), a failed command, a lock collision, or a state correction (`set`, `undo`, `cancel`, `resolve`) |
| owner communication | `AskUserQuestion`, a call carrying `--owner-said` or `--by owner`, or a memory note |
| needed client operation | `Agent` (track or reviewer), `SendMessage`, `TaskStop`, Cron, Monitor, ToolSearch, `pulse-check` in a pulse turn, dispatch (`fill`, `start`, `resume`, `pick`) |
| existing automation not used | a hand `receive <id>` after `autonomy.transitions safe` (16.12 10:28Z), a hand `--defer-all-L` after that time, or `pulse-check` outside the cron |
| missing automation | a hand `receive` before the switch, `receive --wait` polling, reading or grepping background output (`tasks/b….output`), a `review-item` call per finding, copied triage verdicts, `merge`, WIRE apply and close, `git commit/merge/push`, `park`, `continue`, `gates`, `handover`, a file grant by hand |
| needed judgement | reads (Read, Grep, Glob, `show`, `info`, `git log/diff`), editing plans and code, `add`, `plan`, `decide`, `approve`, refining a task with `edit` |
| unknown | the rest |

- **Hand check:** 26 calls spread evenly over the sample, read one by one. The class was right in 25. One `review-item
  … --batch` (a LOW finding moved one at a time) could also count as "automation not used". Two pulse turns were
  counted for a task only because the pulse output named it. That is why the fractional figures are given too.
  26 of 797 sample calls is a small check, and the whole-window figures (12,570 calls) were not checked by hand at
  all: they use the same rules unchecked. A second run should check a larger sample by hand (about 100 calls) and a
  few whole-window rows before the class shares are used for a decision.
- **Tokens:** the input, cache-read and cache-creation tokens of each API request, split equally over the tool calls
  of the turn.

## Whole-window classes

| Group | Calls, whole window | Share | Context tokens (M) | Calls after the switch | Share after |
|---|---|---|---|---|---|
| missing automation | 4,234 | 34 % | 745 | 431 | 31 % |
| needed judgement | 4,103 | 33 % | 537 | 470 | 34 % |
| needed client operation | 2,015 | 16 % | 342 | 256 | 19 % |
| workflow error | 1,309 | 10 % | 185 | 91 | 7 % |
| owner communication | 384 | 3 % | 51 | 37 | 3 % |
| unknown | 232 | 2 % | 33 | 14 | 1 % |
| needless repeat | 197 | 2 % | 26 | 2 | 0.1 % |
| existing automation not used | 96 | 1 % | 17 | 71 | 5 % |

The sample (797 calls) has the same order: missing automation 350, needed client operation 228, needed judgement 97,
existing automation not used 53, workflow error 51, unknown 9, owner communication 8, needless repeat 1.

Turns by cause, whole window: background notice 1,038, hand-back 741, owner 444, pulse 417, agent notice 85. After the
switch: hand-back 90, background notice 85, pulse 43, owner 30, agent notice 10.

## Driver 1: the hand receive loop

What happens per delivery: the hand-back wakes the orchestrator. It runs `ravenseat receive <id>`, which goes to the
background. A background notice then wakes it, and it greps the output file for the `receive --wait <run> --until-done`
line. It runs that line in the background too, and the next background notice wakes it again to read the outcome.

| Evidence | Sample (797 calls) | After the switch (1,372 calls) | Whole window |
|---|---|---|---|
| Reading or grepping background output | 123 | 157 | 1,106 |
| Hand `receive <id>` (not refused) | 60 | 64 | 415 |
| `receive --wait` polling | 37 | 41 | 450 |
| **Total** | **220 (28 %)** | **262 (19 %)** | |
| Background-notice turns | 121 of 401 sample turns (30 %) | 85 of 258 turns (33 %) | 1,038 of 2,726 (38 %) |

The auto-receive was on, but it ran only 5 times (`times.jsonl` `auto-transition`: OWNER-FIRST-SETTINGS-1, RG-1,
BATCH-LOCK-1, GATE-24, KS-S7-REST-1). It was not the RESULT line that stopped it: 47 of the 49 tasks merged after the
switch had a line it accepts (status DONE, gates TARGETED or OK, ownerQuestions 0, head= present; the other 2 had an
owner question). It was stopped by the hand receive that came first (see the next section), and by the limit of one
automatic receive per pulse (`plugin/scripts/orchestrator/lib/autonomy.js:172`).

## Manual before automatic

The check the mission asked for: does "manual before automatic" come from the agent's finish notice waking the
orchestrator before the next pulse?

| What woke the turn of a hand `receive <id>` (refused calls included) | Before the switch | After the switch |
|---|---|---|
| Agent hand-back | 387 | **50** |
| Background notice | 62 | 6 |
| Pulse | 39 | 9 |
| Owner | 40 | 1 |
| Agent notice | 6 | 2 |

- **Yes.** After the switch, 52 of 68 hand receives (76 %) ran in a turn woken by the agent's own finish notice
  (hand-back or agent notice). The median was 6.6 minutes before the next pulse arrived.
- The hand receive then blocks the automatic one: `decide()` skips a task with "a receive runs or is claimed for it
  already" (`autonomy.js:90`, `:168-170`).
- The pulse itself also asks for the hand step. The cron prompt says "Receive delivered tracks, record triage
  verdicts, merge approved work". For a delivery the auto-receive skipped, `pulse-check` keeps printing `RECEIVE <id>
  … Next: ravenseat receive <id>` without the reason for the skip (`autonomy.js:14`: "the RECEIVE line stays as
  today"). Examples on 16.12: BATCH-S20 was printed at 1, 12 and 22 minutes, and GUARD-RETIRE-B5b at 9, 13 and 22
  minutes, before a hand receive.
- AUTONOMY-FINISH-1 (merged 16.12 18:48Z, 19:48 local) changes the final states of the auto-receive. It merged
  inside the window, but only about 10 minutes before its end, so its effect is not measured here.

## Driver 2: merge and wiring by hand

| Evidence | Sample | After the switch | Whole window |
|---|---|---|---|
| `ravenseat merge <id>` (incl. `--resume`, `--without-fill`) | 35 | 54 | 582 (2.5 per merged task) |
| WIRE apply and close (`wiring`, `wire(...)` commits) | 27 | 31 | 279 |
| `git commit` by hand on main | 15 | 22 | 190 |
| `park` and `continue` around the merge lock | 23 | 16 (continue) | |
| Failed merges and lock collisions (`Another ravenseat merge is running …`) | 11 | | |
| **Total** | **≈ 111 (14 %)** | **≈ 123 (9 %)** | |

The queue runs in `safe` mode. The auto-wire (GATE-AUTO-WIRE, commit dc2ef362) only acts in `full` mode, so every WIRE
line is still applied by hand. Batch merges (auto-batch) cover only part of the merges. Most tasks are merged one by
one after their reviewers come back.

The failed merges and lock collisions are workflow errors by the Method's rules. They are listed here because
follow-up 2 removes them. Without them the sample total is about 100 calls (13 %), still second.

## Driver 3: review bookkeeping, one call per finding

| Evidence | Sample | After the switch | Whole window |
|---|---|---|---|
| `review-item <id> <finding> --reject/--task/--batch …` (one call per finding) | 73 | 81 | 522 |
| Triage verdicts copied by hand | 1 | 16 | (in the row above) |
| LOW findings deferred by hand after the auto-defer was on | 4 | (in the 71 "automation not used") | |
| **Total** | **≈ 74 to 78 (9 to 10 %)** | **≈ 97 (7 %)** | **≈ 522 (4 %)** |

The 4 hand deferrals in the sample were `review-item … --batch` calls, so they may be counted in the 73 of the first
row as well: the sample total is 74 when they are, 78 when they are not. Either way the driver stays third.

Reviewer spawns (`Agent` with a review package: 57 in the sample, 66 after the switch, 477 in the whole window) are not
in this total. The Method classes every `Agent` call as needed client operation, and follow-up 3 does not remove them.
An earlier version of this report counted them here and ranked this driver second (17 % and 12 %).

The judgement (reject, defer, place in a rest task) is real work, but the calls are clerical: OWNER-LINE-3 alone needed
one call per finding (`reviewer-gap#2:H1 --reject wont-fix …`, `reviewer-gap#3:L1 --reject duplicate …`). KS-S30 and
DRAFT-RESULT-FIX-1 moved LOW findings one at a time with `--batch` while the auto-defer was on.

It stays third, but narrowly. After the switch, workflow errors as a whole come close (91 calls, 7 %). They are not
ranked as one driver because they have many separate causes (hook denials, wrong command shapes, failed commands,
state corrections), and their largest part, the OWNER FIRST denials, is mostly solved (next section).

## A large driver that is mostly solved: OWNER FIRST denials

The OWNER FIRST / OWNER ACK hook denied 849 orchestrator calls in the window. It was the largest waste of 12 to 14
December: 145, 206 and 357 calls per day (UTC days). It fell to 108 on 15.12 and to 33 on 16.12, after the owner-first fixes. What
was waiting in the queue at the time of a denial: a task notification 385 times, an owner message not yet answered
281 times, a subagent hand-back 78 times. Most of the denials fell in owner turns (345) and hand-back turns (294).
Because the figure on 16.12 is low, it is not ranked as a remaining driver. A new audit should check that it stays low.

## Suggested follow-ups (input for the owner, not built here)

1. **Receive without the hand step.** Have the delivery start the auto-receive itself, so no pulse wait is needed. Or
   have the hand-back turn leave an eligible DONE delivery to the auto-receive, and change the pulse prompt text that
   asks for a hand receive. When the auto-receive skips a delivery, `pulse-check` should say why, and a background
   notice should carry the next command so the output file need not be grepped. Expected gain: about 4 to 6 calls and
   2 background-notice turns per accepted task.
2. **Merge and wire a reviewed-green task without hand steps in `safe` mode.** Let the auto-wire act for non-protected
   paths, and merge a task with green reviews and no open items by itself. This removes most of the 2.5 merge calls
   per task, the hand wiring commits and the lock collisions.
3. **One call for all of a review's findings.** A single `review-item <id> --apply <file>`, or reviewers write their
   items directly, so the orchestrator confirms only the decisions. Also, `--batch` per finding should not be needed
   once the auto-defer is on. The reviewer spawns themselves stay.

## Limits

- **Timing:** the dependencies of this task (DRAFT-RESULT-FIX-1, AUTONOMY-FINISH-1, ROUND-CAUSE-REST-1,
  TEST-BRITTLE-1, CTX-START-BUDGET-1, COST-METRICS-FIX-1) were merged between 17:02Z and 18:48Z on 16.12 (18:02 to
  19:48 local; merge commits and `times.jsonl` `done` events). All six fall inside the window, but the last two
  (COST-METRICS-FIX-1 at 18:47Z, AUTONOMY-FINISH-1 at 18:48Z) are followed by only about 10 minutes of it, and the
  first by less than two hours. No period of normal use after all of them exists yet. "After the switch" (10:28Z to
  18:58Z on 16.12, 49 merged tasks) is therefore the closest window, and it measures the state before these fixes.
  A second run a few days later, with the same rules, would show their effect.
- **Small fix sample:** only 10 K tasks with a fix round and 6 KS tasks in the sample, so their medians are
  indications.
- **Class rules:** the classes come from rules, not from reading every call. The hand check agreed on 25 of 26 calls.
  The Grep tool's path is not stored, so a Grep on a background output file counts as judgement, not as driver 1. That
  undercounts driver 1.
- **Attribution:** a turn counts for every task it names. A pulse turn that only lists a task raises that task's turn
  count, so the fractional figures are the fairer per-task number.
- **Earlier baseline:** the figures are not directly comparable with the 14.12 baseline (4.65 mechanical turns per
  merged task). That one used several transcripts and another week. Two hotfix modes and an owner-heavy period fall in
  12 to 14 December here.
