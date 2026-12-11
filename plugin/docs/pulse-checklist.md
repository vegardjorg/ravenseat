# The rescue pulse checklist

A short checklist the orchestrator session goes through every few minutes while the queue is stalled. It does not
repeat what the tools already do: each item says what `ravenseat pulse-check` (the read-only ACTION lines) and the stuck
sweep (inside `pulse-check`: it fixes the safe cases once by itself, `FIXED` and `STUCK` lines) already cover, and what is
left for the orchestrator to check itself.

## How it runs

- Offered, never started by itself. When the queue looks stalled, `pulse-check` and the text after a compaction carry
  one line, once per stall: `The queue looks stalled (<reason>). A rescue pulse checks it every 5 min: ravenseat rescue
  on`. The orchestrator asks the owner ONE question with a recommendation, and turns it on only on a yes. The stall
  reasons: the stuck sweep met the same item a second time (or its fix failed), a gate slot holder alive with no
  progress, or a delivered track not received for twice `stuck.receiveAfterMin`. `rescue.offer: false` turns the
  offer off.
- `ravenseat rescue on [--every 5m] [--hours <n>]` prints a `/loop` line and a CronCreate prompt (for a session
  without `/loop`). Their prompt points here and runs `ravenseat pulse-check --include-owner --until <end>`, so the
  loop ends itself at the end time (`LOOP END`). The schedule is Claude Code's own; Ravenseat has no timer.
- `ravenseat rescue off` says how to stop it (CronDelete, or end the `/loop`) and makes the next tick print `LOOP END`.
  `ravenseat rescue status` says whether it runs. Unlike the away loop, the owner writing does not end it.
- Settings: `rescue.offer` (on), `rescue.everyMin` (5), `rescue.maxHours` (10).

## The rules for every item

- Each item is OK, or FOUND with the action taken. Act on what is safe; anything that needs the owner goes in the chat
  as text with a recommendation, never as a dialog, and nothing that needs the owner's word is done without it.
- If the project keeps a stall log, a FOUND item gets a row there.
- Act on the `ACTION` lines first: each names its exact next command.

## The checklist

| # | Item | Covered by `pulse-check` | Covered by the stuck sweep | The orchestrator checks itself |
|---|------|--------------------------|----------------------------|--------------------------------|
| 1 | **Freeze**: a track or helper with no sign of life | `SILENT`, `GONE`, `NO AGENT` | `silent` (resumes once), `stuckRun` (a wait-mode run with no output), `lostWaiter` (the background wait died) | a helper agent with no new output for about 20 minutes; a background shell older than its expected time |
| 2 | **Gate slot**: who holds it and for how long | the `GATE QUEUE:` line (with `--include-owner`, or with ACTION) | `unverified` (the base gate stopped only by its time budget: rerun once) | a holder that is finished, dead or silent far past its budget: free it the way the gate queue docs say; the rescue offer names a holder with no progress |
| 3 | **Delivered, not received** | `RECEIVE <id>` | `delivered` (starts `receive` once), `partialGates` (PARTIAL only because the gates never ran) | receive one at a time, and not while a wide gate runs |
| 4 | **Received, not reviewed** | | `staleReview` (in review past `stuck.reviewDays`) | a task in review with no reviewer started; a RED receive with no failing test (a slot wait or a timeout) is not a real red: no fix round, queue it for the next gate |
| 5 | **Reviewed green, not merged** | | `staleReview` | merge it, or add it to the next batch when the project merges in batches |
| 6 | **Merge beside a busy gate slot** | | | tasks whose only blocker is the gate slot: a small task can merge into an open side batch (its wiring applied); a reviewer needs no slot and can start on the branch diff. One full gate per batch when the slot frees |
| 7 | **Slots idle** | `START <n>` (after the start guards) | `fixFirst` (a base fix task jumps the slots) | free slots with startable tasks and no fill this round: `ravenseat fill` and start what it prints |
| 8 | **Started without an agent; branch held by a finished worktree** | `NO AGENT <id>` | `pickedLong` (picked for `stuck.pickedHours`) | a finished worktree that still holds a branch: `git -C <worktree> switch --detach` |
| 9 | **Machine memory** | | | free memory low, or a shell killed: do not start wide gates in parallel |
| 10 | **Dialog risk** | | | no flag-like words inside a text argument; no owner-only command without the owner's yes |
| 11 | **Owner items** | `FOR THE OWNER:` (with `--include-owner`) | | end the answer with `N waiting on you: <ids>` when pulse or receive printed it (a changed set); unchanged: leave it out |
| 12 | **Handover note** | | | updated after every merge or decision |
| 13 | **Hook trouble** | | | a hook error or timeout in the last round (a PreToolUse hook that times out blocks the call); two in a row: tell the owner |
| 14 | **Old code running** | | | a merged fix to the tooling only acts after the install is updated and Claude Code restarts: say so to the owner |
| 15 | **Silent denies** | | | a denied call must show up as an owner question; a track denied the same thing twice is stuck, not working |
| 16 | **Unapplied wiring** | `WIRING <id>` | | every merged task has its wiring lines applied before the gate |
| 17 | **Base drift and a red base** | | `ciGreen`, `unverified`, `fixFirst` | the base branch moved since a batch was cut: merge the base into the batch before its gate; a red batch blocks every batch stacked on it |
| 18 | **Inflated fix-round counts** | | | fix rounds written from slot waits count toward the plateau check: resolve or delete them before a real fix round starts |
| 19 | **Wind-down or usage pause** | `START` stays away; `DRAINED` | | a context wind-down or a usage-limit pause: nothing starts; say so, do not wait |
| 20 | **Unpushed size** | | | many commits ahead of the remote (the after-compact text shows the count): remind the owner once that a push with a green full gate is due; never push yourself |
| 21 | **Dependencies and the pulse itself** | | `cancelledDep` (moves a dependency to its one known replacement), `pulseStale` (the pulse stopped) | |

## The answer

- All OK: one line, `Pulse HH:MM: OK`.
- Otherwise only the FOUND items, one line each with what was done, then `N waiting on you: <ids>` when pulse printed it (only when the set of open ids changed).
- On `LOOP END`: stop the loop (CronDelete, or end the `/loop`) and say so in one line.
