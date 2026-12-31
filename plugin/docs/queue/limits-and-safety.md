# Work queue reference: limits and safety

"Stop starting new tasks. Let the running ones finish."

Say that to Claude when you want to wind down for the day. If a task has stopped making progress, ask "What is it
waiting for?" before you restart it. Most waits end by themselves.

Part of the [work queue reference](../queue.md). When something stands still, limits, the heavy-gate queue, the wait mode, temp folder, processes, the clean copy, git hooks, control files, overrides, your Claude setup.

## When something stands still

Start with `ravenseat explain <id>`: it names what holds one task, and it changes nothing. Then find the line you see:

| You see | What it means | Is it safe to wait? |
|---|---|---|
| A task that is blocked | It depends on another task, shares a hard-locked file or a DB object with one, or waits for your answer | Yes, unless it waits for you. Then the answer is what clears it |
| A parked task | It is on hold, with no agent. `next` and `start` skip it | Yes. It uses nothing. The hold ends at its date, if it has one, or when someone lifts it |
| `THE MACHINE IS FULL` (exit 7), or fewer slots than you set | Free memory is low. Running tracks go on and still use it | Yes. `ravenseat limit` shows the load and the slots now |
| A check that waits for its turn | Another heavy run has the slot. `ravenseat status --gates` shows who runs and who is next | Yes. The task keeps its agent slot and its files meanwhile |
| `RUNNING` with a `Next:` command | The check goes on in the background. It is neither green nor red yet | Yes. Run the `Next:` command, not the check again |
| A check stopped by its time limit | With no failed test and no red command, it is unverified: neither passed nor failed | The merge can go on. The next full run or CI decides ([the rule](#long-calls-the-wait-mode)) |
| `USAGE LIMIT` (exit 12) | The subscription's limit is reached. New tracks and fix rounds wait | Yes, until the reset. If the session itself stopped, start the queue again |
| A permission dialog, or a question to you | An override, a push or a choice is yours | No. It waits until you answer |
| `Queue drained` or `MERGE HOLD` (exit 15) | Someone paused new starts, or only the merges | Yes. `ravenseat resume` lifts the drain; a merge hold ends after 2 hours |
| `SILENT` on a running task | No sign of life for a while (20 minutes unless you changed it) | Look first: `explain` shows the last sign of life and its source |

When a guard holds a step in the chat (`Held (...)`), answer `override` and that one step goes through, once. It never opens a hard stop such as a
force push. Pick your own word on the board (`approvals.overrideWord`, see [configuration](configuration.md)). Claude Code only.

Three different things can be taken, and freeing one does not free the others:

- **An agent slot** (`maxConcurrent`): how many tracks run at once in this queue. When `receive` or
  `merge --without-fill` ends with a slot free and a task ready, its last line says so, with the `fill` command.
- **A slot for a heavy check** (`gateQueue.slots`): how many long test runs go at once on the whole machine.
- **A hard-locked file or a DB object**: held by the task that owns it, so no other task that owns it starts.

## Limits and safety

- `maxConcurrent` (parallel tracks), `maxDPlus`, `maxPerDomain` and `maxDb` stop the queue from starting more than
  the codebase and your plan can take.
- Two tasks that own the same DB object or hard-locked file (a migration, a hotspot, `CLAUDE*.md`, `README.md`,
  `package.json`) never run at the same time. Two that own the same ordinary file may: they merge one at a time, and the second may
  need a hand merge. So `depends_on` is for a task that needs the other's result; a shared file alone is no reason. With
  `locks.mode: "hard"` every shared file blocks.
- `dailyBudget <usd>` stops new starts when the day's measured spend (API-equivalent) is used up. The night window
  (`nightRun`, `nightWindow`) can pause starts at night.
- The load guard (`limit minFreeMemoryPct 15`, or `loadGuard.minFreeMemoryPct` in the config) stops new starts with
  exit 7 ("THE MACHINE IS FULL") while free memory is below the limit. Default 10 % (off on macOS, which counts the page cache as used; set a number
  there to turn it on). Running tracks finish;
  `start --force` and `fill --over-load` override. With no track running, one track may still start unless free
  memory is below `loadGuard.idleFloorFreeMemoryPct` (default 5 %), and the LOAD line says so.
- The usage limit: when a turn ends because the subscription's limit is reached, new tracks and fix rounds stop with
  exit 12 ("USAGE LIMIT") until the reset, since they would only fail and use up fix rounds. Running tracks are left
  alone, and delivered tracks can still be received and merged. The StopFailure hook (Claude Code 2.1.78 or newer) reads
  the reset time from the session's transcript. A plain 429 does not pause anything, and a limit with no reset time
  pauses for one hour. The pause also ends by itself when the orchestrator session's own status line, after the
  limit was hit, shows a new percentage below 100 % for the same window (the quota was reset early); the pulse says so
  once. Another session's reading, or an old percentage shown again, does not count, and a new orchestrator session
  lifts it at its first change. An account's own pause is not lifted this way.
  A builder or reviewer that Ravenseat runs itself, for a queue led by Codex or Antigravity, starts the same pause when it
  ends at the limit of the client that leads. The client's own quota reading is asked
  first: a full window that has not reset starts the pause and gives the reset time. Without one, the words of its message do.
  Another client's limit does not pause the queue this way. `pulse-check` shows the pause, `wait --pulse` ends when it is
  over, and the wake message to a Codex session is held until then.
  After the reset the pulse names the tracks that were running once;
  `resume <id> --reason context` gives a stopped one a new agent without counting a fix round. `limit usageLimit clear`
  lifts the pause, `start --force` starts one task anyway, and `usageLimit.pause: false` turns it off. Ravenseat does not
  wake a stopped session. Claude Code continues an interactive session after the reset in most setups, but not in
  Remote Control or background sessions, not for a reset more than 24 hours away, and only three times in a row;
  otherwise start the queue again yourself.
- Several accounts, clients or local models (`usageLimit.scope`): with the default `queue`, any limit the queue sees
  pauses every new start. Only the queue's own sessions count: the orchestrator's bound session and running queue
  tracks; a one-off `claude -p` on another profile is ignored. With `account`, a launcher started through
  `tracks.launch` names the account a track runs on (`"account": "<id>"` in its stdout JSON, 1 to 64 of letters,
  digits and `. _ @ : -`). A limit hit by that track pauses only that account: the launch file lists it under
  `paused_accounts` (`[{ "account", "until" }]`) so the launcher starts the work on another account or later, and
  the pulse names it. A limit of the orchestrator session, or of a track whose launcher named no account, still
  pauses the queue. To never pause, set `usageLimit.pause: false` (a weakened guard: you take the responsibility for
  tracks that start into a limit).
- Load-aware slots: above that hard stop, the number of parallel slots follows the load instead of always being
  `maxConcurrent`. With many parallel tracks the machine, not the token quota, is often the limit: gates slow down
  and go red from memory and timeouts, and the reruns cost more than the extra tracks gain. The rule:
  - all slots at or above `loadGuard.allSlotsFreeMemoryPct` free memory (default 15 %, off on macOS; keep it above the hard limit, doctor warns otherwise);
  - `loadGuard.minSlots` (default 1) at the hard limit `minFreeMemoryPct`;
  - linear in between, rounded down. With `maxConcurrent` 5 and the defaults: 15 % free gives 5 slots, 12 % gives 2,
    10 % gives 1. A limited round prints how to change it (`ravenseat settings set loadGuard.allSlotsFreeMemoryPct <n>`, `ravenseat limit minFreeMemoryPct <n>`); fill, pulse and the board's status line give one over-time hint when a ceiling (memory, gate slots; maxConcurrent on the board only) held work back in 3 of the last 6 rounds within an hour (lib/limitHint.js);
  - CPU is optional: set both `allSlotsCpuPct` (all slots at or below, e.g. 60) and `minSlotsCpuPct` (`minSlots` at
    or above, e.g. 95). It costs a ~200 ms CPU sample per command. The lower of memory and CPU wins;
  - new starts = the slots minus the tracks already running. An unknown measurement never limits.

  `fill`, `next`, `start` and `show` print the reason (`LOAD: 2 of 5 slots: free memory 18 % (all slots from 40 %)`),
  `state` has `loadSlots`, and `ravenseat limit` shows the load and the slots now. The floor of 1 means this rule alone
  never stops the queue; only the hard guard does. Turn it off with `loadGuard.adaptive: false` in the config or
  `QUEUE_LOAD_ADAPTIVE=off`; `fill --over-load` and `start --force` skip it for one call.
- The drain: `ravenseat pause --drain [--reason "…"]` stops new starts for the whole queue and lets the running
  tracks finish. When the owner says "stop new tasks", "let them finish" or "stop the queue after this", the
  orchestrator runs it; `ravenseat resume` (no id) lifts it. It is stored in the queue file, so it survives a
  compaction and a new orchestrator session. While drained, `fill`, `next` and `start` start nothing (exit 15, one line
  naming `ravenseat resume`; `start --force` on the owner's word still starts one); receive, review, merge, fix rounds
  and continuations go on. `show`, `pulse-check`, the after-compact text and the board's "Next up" carry one line:
  "Queue drained since <time> (<reason>); `ravenseat resume` to start new tracks." When the last running track is
  merged or parked, `pulse-check` says `DRAINED: nothing running` once. No setting: it is off until the owner asks.
- The merge hold: `ravenseat pause --merges [--reason "…"]` holds only the merges while a push is tested, so the
  proven tip stays the tip and a red proof is fixed on main with no rebase. `merge`, `merge --batch`, the pulse's auto
  batch and `run --once --auto-merge` start no merge (one `MERGE HOLD` line, exit 15, not a failure); fill, start,
  receive, reviews, resume and continue go on, and a merge already running finishes. `pulse-check` shows the line and
  counts no STALL for it. `ravenseat pause --merges --off` lifts it; it ends by itself after 2 hours.
- Plain phrases: the owner talks, the orchestrator acts and answers short (guidance, not a setting).
  - "I'm leaving", "I'm offline", "going to bed": save any open owner instruction with `ravenseat handover rule`
    (handover.json; queue.json has the rest) and answer one line, "all saved". Keep running tracks going.
  - "back", "I'm back": stop an away loop if one runs (the context hook says so), then `ravenseat since`: what was
    done and what is stuck in at most 8 lines, then what waits on you grouped and numbered, so the owner answers
    "1, 3 as recommended".
  - "cut to <n> tracks": `ravenseat limit maxConcurrent <n>`, after noting the value it had; "back to normal": set
    that value again. Running tracks are never stopped for it.
  - "stop new tasks", "let them finish": `ravenseat pause --drain` (above); "push": push-check, then the push.
  - "send security reviews to Codex": `ravenseat route security codex`; "who does what": `ravenseat route`; "set the
    routing back": `ravenseat route reset`. Say which company then gets the code (the row names it).
  - "let me try it before it goes in": `ravenseat pause --merges --task <id> --reason "<why>"`, at any time before the
    merge. It stops only the automatic merges, so do not type the merge either until the owner says so. When the task is
    received, give the owner the worktree path (`git worktree list`) and what to look at; the owner starts the app. A
    change: `ravenseat resume <id> --reason fix --answer "<their words>"`; the hold stays, and after the next receive
    give the path again (a new agent has a new worktree). "Merge it": `ravenseat merge <id>`, which ends the hold. A
    question on `merge_waiting_on` with the choices "Merge it" and "Change it" holds too, and only a clear yes ends it:
    the choice, its number or its exact text, or a short "yes" or "as recommended" (also "ja", "som anbefalt") when
    "Merge it" is the recommendation. Any other answer ("Change it", "Merge it, but ...", free text, or "Merge it" with
    a note that is more than such a short yes, also a "thanks") keeps the task from merging: read it, then start a fix
    round (`--reason fix`), whose new commit ends the hold, or record "Merge it" when that is what the owner means. A
    question without such choices is released by any answer, whatever it says.
  - "build it in three ways, I will pick": one task that owns one file per version plus the final file, held the same
    way. The pick is one fix round that keeps the chosen version under the final name and deletes the others. Only when
    the versions must change the same existing files: one task per version, each held the same way, and `ravenseat park
    <ids>` once all are received. Then `ravenseat continue <id>` and `ravenseat merge <id>` for the picked one,
    `ravenseat set <id> cancelled` for each of the others, and the cleanup lines that prints (they delete that version).
- Heavy gate runs take turns on the whole machine: [the queue for heavy gates](#the-queue-for-heavy-gates).
- With a migration flow, `start`, `fill` and `pick` skip taken blocks: a migration file, the block of a task that is
  not finished, or a block named on a "migration block" line in an active prompt file (a move by hand).
  `next-migr` refuses a number inside a taken block.
- In soft lock mode (`locks.mode: "soft"`) a protected path is a hard lock only when it is an instruction, hook or config file: program source in a protected code folder (such as `scripts/orchestrator/`) is a SOFT LOCK, since protection decides who approves the merge, not who may work at once; `locks.hard` makes such a file hard again.
- Two tasks that own the same lock file never run at once, in any folder: the JavaScript ones, `uv.lock`, `poetry.lock`, `pdm.lock`, `Pipfile.lock`, `Cargo.lock`, `go.sum`, `Gemfile.lock` and `composer.lock` are hard locks by default. Your own `locks.hard` list replaces the whole default list.
- Times are the machine's local time: the night window, the day the daily budget counts, the weekly quota reset
  and the statistics per day. To use another time zone, set the `TZ` environment variable (for example
  `TZ=America/New_York`) for Claude Code.
- Agents may only ADD proposals. Approval, merging and pushing belong to the orchestrator and the owner.

### The queue for heavy gates

The load guard looks when a track starts; it cannot stop several long test runs from landing at the same moment later. So
`gates.mjs --quick` and `--full` wait for a free slot when the longest of the last 8 complete runs of the same kind in this
project's time log took at least `gateQueue.heavyAfterSec` (default 120 s); a run cut off by its budget or a stall, or one
whose commands were not all run, does not count. So one short run never switches the queue off. No history counts as
light, so a small project never notices it.
The gate queue is developed and run on Windows, CI runs its tests on Linux and Windows, and it has not been tried on
macOS.

- One slot by default (`gateQueue.slots`), shared by all worktrees and projects of your user on the machine: folders under
  the system's temp folder, `ravenseat-gate-queue-<user>`. No service runs.
- The run prints one line saying who it waits for and its place in line, and looks again every 3 seconds.
- Waiters are served in order. Base runs go first: a run in the main checkout (the gate after a merge, the full gate
  before a push, `ravenseat machine --measure`). Then receive runs (the orchestrator's gate on a track's worktree),
  then a track's own runs. Within a class it is first come, first served. A waiter that has waited
  `gateQueue.agingMin` minutes (default 10) counts as a base run, so a track run is never starved. Each waiter keeps a
  ticket in `waiting/` under the queue folder and touches it every poll; a ticket whose process is gone, or that has
  not been touched for 2 minutes, is ignored, so a crashed waiter never blocks the line.
- `--timeout-sec` starts when the check starts, not during the wait. The wait goes into the `gate` row as `wait_sec`;
  `duration_s` does not include it.
- A slot is free again when the run ends, also on a red run or a signal. The run holding a slot touches it every 30 s; a
  slot whose process is gone, or whose heartbeat stopped `gateQueue.staleMin` minutes ago (default 5), is taken over, and
  no slot is held past 6 hours. One process at a time takes a stale slot over (a guard folder `slot-<n>.takeover`),
  and only when it still is the holder judged stale; a busy release is tried again for about half a second. An older
  Ravenseat sharing the queue does not read the evidence lock's `ceilingSec` and still takes a live lock holder after
  6 hours. `0` turns the heartbeat off (a slot is then taken over after 3 hours, as in older
  versions, which share the queue fine). A queue that cannot be used (no write access) runs the gate without it.
- `ravenseat heavy -- <command>` runs any heavy command (a test suite, vitest, a red team run) in a slot the same way:
  it waits, holds the slot with a heartbeat, passes the output through, frees the slot and exits with the command's
  code. In a track, the Bash hook notices `npm test`, `vitest`, `jest`, `playwright` and `redteam` run without it:
  `processGuard.heavyQueue` `warn` (default) adds a note, `deny` stops the command with the wrapped one to use, `off`
  says nothing. The hook never waits itself, and the words after `--` meet every other guard as a command of their own.
  From a track's worktree it waits in slices, see [Long calls: the wait mode](#long-calls-the-wait-mode).
  `ravenseat heavy --now` takes no slot and is ended after 20 minutes. It leaves a row in `now/` under the queue folder while it runs, so the cleanup
  of a merged track keeps a folder it still uses. With the gate queue off there is no row.
- `ravenseat doctor` has an INFO line `gatequeue` with who holds each slot (project, track, command, minutes, last
  heartbeat) and who waits in which order, and `ravenseat pulse-check --include-owner` adds one `GATE QUEUE:` line. Both
  only read; a quiet queue gives no line.
- `--precheck` and the commands of a separate base gate (`baseGate.commands`) do not queue. A gate command never queues:
  gates.mjs gives it `QUEUE_GATE_QUEUE=off`.
- `gateQueue.enabled: false` turns the queue off, `QUEUE_GATE_QUEUE=off|on` overrides that for one call, and
  `QUEUE_GATE_QUEUE_DIR` moves the folder.

The gate queue cannot deadlock with the other locks: the merge lock never waits (a second merge is refused at once), the queue's lock is
held only for short edits and never around a gate run, and a process in a slot takes neither. `ravenseat merge` does hold the
merge lock while its gate step waits for a slot, so other merges in that project are refused during the wait.

Apart from that queue, a run that records gate evidence (receive, merge, and runs in the main checkout) holds the evidence
lock of this project for as long as it runs: `<data folder>/gate-evidence.json.lock`. The tamper check compares the whole
evidence store before and after the run, so two such runs at the same time (two tracks received at once, or a second
session) used to read each other as tampering. Now the second one waits, looks again every quarter second, and its
`--timeout-sec` starts after the wait. A holder whose process is gone is taken over; a lock folder that cannot be used
means no lock, never a stuck gate. A gate command never waits for it: gates.mjs gives it `QUEUE_EVIDENCE_LOCK` with a token for this store only, so a
gate command whose tests run Ravenseat on a project of their own still takes that project's lock. The token is a hash
of the store's path: it reveals no path, but a command that knows the path can compute it (the gate environment is no
isolation, see lib/gateEnv.js).

### Long calls: the wait mode

Claude Code's Bash tool stops a call after 120 s unless it is given a timeout (600 s at most), and a wait over 300 s misses
the 5 minute prompt cache. A gate run can take longer, so `ravenseat gates`, `ravenseat receive` and `ravenseat merge` block
for at most 280 s. A run that is done by then prints exactly what it printed before and keeps its
exit code. A run that is not done goes on in a detached process, and the call ends (exit 0: RUNNING is progress, not a failure; exit 75 only with `QUEUE_WAIT_EXIT75=1`, the old code for a script that loops on it) with one line:

```
RUNNING: ravenseat gates --quick (run gates-mbx1k2a3f9c1), started 2026-11-13 10:00:00 UTC. In the background: ravenseat gates --wait gates-mbx1k2a3f9c1 --until-done (Bash run_in_background, no timeout; one notification when the run ends). Next: ravenseat gates --wait gates-mbx1k2a3f9c1 (Bash timeout 300000)
```

The `Next:` command waits for the same run, shows only the output the earlier call did not show, and blocks again for at
most 280 s. A track runs it in the foreground with the Bash timeout the line names; never a poll loop.

**A track** (a call from a linked worktree) blocks for at most 170 s, since Claude Code moves a foreground command to the
background after 180 s, also when it was given a longer timeout. `ravenseat heavy` then works the same way: a run over 170 s
prints `RUNNING`, and `ravenseat heavy --wait <id>` waits for that run and ends with the command's exit code. Every
`ravenseat heavy -- <command>` starts a run of its own, also when the same command is already running, since the files may
have changed. It waits until the command is done, as before, in the main checkout, in a terminal, with `QUEUE_WAIT=off`,
and inside another Ravenseat command (a gate or a done command); so it does, with one line, when `<data folder>/runs/`
cannot be written.

**The backgrounded form** (`In the background:`, `--wait <id> --until-done`) is the one exception to "never
`run_in_background`": it is for a session that has other work while the run goes on (the orchestrator). Started with Bash
`run_in_background`, it waits until the run ends and exits once with the run's own output and exit code, so the session
gets one notification instead of a RUNNING line and a restart every 280 s. It ends early with the RUNNING line (never
green; exit 75 when it stalled, exit 0 on an interrupt, exit 75 for both with `QUEUE_WAIT_EXIT75=1`), when the run printed
nothing for `wait.stallSec` (default 1800 s; a `STALLED:` line first) or on an interrupt; the same command resumes the same run by id and shows only what was not shown yet. `--until-done` also works on
the first call (`ravenseat receive <id> --until-done`); it never reaches the command itself and is not part of the run's key.

The line names the backgrounded form only when the prompt cache outlives 5 min (`wait.cacheTtlSec`, or
`QUEUE_CACHE_TTL_SEC`): a subscription session writes a 1 h cache, so a long wait keeps it warm. A session
on an API key, a token, a gateway, Bedrock, Vertex or Foundry gets a 5 min cache (detected from `ANTHROPIC_API_KEY`,
`ANTHROPIC_AUTH_TOKEN`, an `ANTHROPIC_BASE_URL` that is not Anthropic's, `CLAUDE_CODE_USE_BEDROCK`,
`CLAUDE_CODE_USE_VERTEX` and `CLAUDE_CODE_USE_FOUNDRY`; their values are never printed),
where one wait past 5 min costs a cold write of the whole context (about 12 warm rounds), so there the 280 s cadence stays
and the line names only `Next:`. The same goes for a call from a track when Claude Code's `subagentPromptCacheTtl` is
`5m`. A subscription in overage also falls back to 5 min and cannot be detected, and neither can a Console
sign-in without a key ([work accounts](../work-accounts.md)): set
`wait.cacheTtlSec: 300` then. The first call goes in the foreground with Bash timeout 600000 (the tool's maximum): it ends by itself after
280 s, so the larger timeout costs nothing and also covers a raised budget. A `--wait <id>` on a finished run
whose output was already shown in full prints the whole output again, with the run's exit code, since the caller has
evidently lost it.

- The same command (not `heavy`) with the same arguments in the same folder on the same commit is never started twice while one runs:
  a second call prints `ALREADY RUNNING` with the run's id and waits for that run.
- A hard cap ends a run that hangs: at least 2 hours, and four times the largest of `gates.timeoutSec`,
  `baseGate.timeoutSec` and `doneCheck.timeoutSec`. The run is then red with `stopped after the time budget of <n> s`, as a
  gate over its own budget is. The gate budgets themselves are unchanged.
- The output and the result are kept in `<data folder>/runs/` for 3 days. They only relay what the command printed: the
  queue state and the gate evidence store stay what receive, merge and the push check rely on.
- Off: `QUEUE_WAIT=off` for one call, and a terminal (a person at a terminal waits as before).
  `--wait <id>` always works. Developed on Windows; its tests run in CI on Linux and Windows, not tried on macOS.

**A gate run stopped only by its time budget is unverified, not red (JAM-1).** When the quick gates or the base check
are stopped by the time budget with no red command before the stop and no failed test in the output, the run proves
nothing either way. At merge, such evidence on the track tip is no evidence: `ravenseat merge` runs the quick gates once
itself, and if that run also stops only at the budget, the merge goes on with one line
(`UNVERIFIED: <id> merged at <sha>; the quick gate stopped at the time budget (<n> s) with no failed test. The next full
run or CI decides.`) and a `merged-unverified` time log row; nobody is asked. A base check before a merge, or the quick
gates after it, that only timed out records the base as `unverified` (`ravenseat show`: `BASE main: unverified at <sha>
(time budget)`): no fix task, nothing frozen, later merges go on and the tip is not checked again; the next green run
replaces it. A failed test or a red command in the same run is red as before, a tampered run stays an owner stop, and
an unverified run on a base already known red keeps it red. After a merge that reused the track's green gate the line
says `(reused gate)` instead, and no new run is needed for it. A green `ravenseat gates --full --evidence` on the same
commit clears either line.

### The temp folder

Tests leave things in the temp folder, and over thousands of runs it fills up. So every run of `gates.mjs` gives its gate
commands a folder of their own through `TEMP`, `TMP` and `TMPDIR` and removes it when the run ends, also after a red run.
Ravenseat does not need to know what your tests leave.

- A folder holding a link or junction is left in place, and the run says so: removing through a link can delete what it
  points at. A killed run also leaves its folder; a later run removes it when the process is gone and an hour has passed.
- The commands of a separate base gate and a task's done command keep the normal temp folder.
- If your tests need the shared temp folder, set `gateTemp.enabled` to `false`.
- `ravenseat doctor` has a `temp` line with the number of entries and the prefixes with the most. It counts and removes
  nothing else: only you can tell what another program's folders are for.

Plugins multiply with the number of agents. A plugin's start hook runs once per agent session, so four tracks and an
orchestrator run it five times, and a hook on a timer runs that much more often. A hook that installs packages can be the
largest source of both temp folders and load. When the machine struggles, look through your installed plugins
(`claude plugin list`) and turn off the ones this project does not use.

### Processes Ravenseat starts

Where Ravenseat starts a process that can run long, with its time budget and how its whole tree is ended:

| Where | What runs | Time budget | Tree ended by | Registered, track tag, lower priority |
|---|---|---|---|---|
| `gates.mjs` runShell | gate commands (`--quick`, `--full`, `--precheck`) | per command (`gates` budgets) | the tree guard (`lib/treeRun.js`), `killTree` at the budget | yes, yes, yes |
| `lib/treeRun.js` runBounded | done commands, red on base, the base gate, the base check in merge, the QA evidence command (`qa auto --run`) | `doneCheck.timeoutSec`, `baseGate.timeoutSec`; QA: `gates.timeoutSec` (null = `baseGate.timeoutSec`) | the supervisor at the budget, the guard when the caller dies | yes, done commands only, yes |
| `lib/waitMode.js` and `lib/waitRunner.js` | wait-mode runs (`ravenseat gates`, `merge` ...) | `wait.hardSec` | the runner at the cap, the guard when the runner dies | yes, when the caller has one, no |
| `queue-board.mjs` openBrowser, `lib/queueUpdate.js` refresh | the browser opener, the update check | 5 s, 3 s | ends by itself | no |
| `cli/ghRun.mjs` ghSpawn, `cli/cloud.mjs` gitRemote | `gh` (issues, doctor, the CI watch, the external CI check in gates), `git fetch` of a cloud track, the cloud branch delete after a merge | gh 20 s; fetch 15 s (pulse) or 2 min (`cloud done`); delete 60 s | ends at the limit, no password prompt for git | no |
| everything else | `git`, `taskkill`, `tar` and short `node` calls of the queue itself | short, synchronous | ends with its caller | no |

The register (`processGuard.register`): each guard writes `<data folder>/processes/<pid>.json` (pid, the pid that
started it, owner, track, kind, start, max time) and removes it when its command ends. `ravenseat doctor` (`processes`),
`ravenseat pulse-check` (`PROCESS <pid>`) and a Checks card name each one that outlived its starter or its time budget,
with the command that ends it and what it started (`processGuard.sweep`). They never touch a process that is not in the
register. `processGuard.autoKill` (off) ends those only after the command line shows a Ravenseat guard.
A heavy run without a track that has run over 30 minutes gets an INFO row and a low card, and a running track over
`tracks.overtimeFactor` times its estimate (2) a WARN row and a card. Neither stops anything. A run for a track
carries `RAVENSEAT_TRACK=<id>` in its environment. With `processGuard.lowerPriority` on, gate, done and base runs
start at BELOW_NORMAL priority, never IDLE. It is off by default: when other work fills every core, a lowered run gets
almost no CPU and can run out of its time budget.

### The clean copy

By default the full gate before merge (`receive`'s run on the delivered tip) runs in the track's worktree. Untracked and
ignored files there, and the shared `node_modules`, can make it green when the commit alone would be red. With
`gates.runner: "clean"` that run happens in a fresh copy of the exact commit under `<dataFolder>/clean-gate`, and the
evidence line says `ran in a clean copy of <sha>, dependencies linked|installed`. `ravenseat gates --full --clean` tries it
once without changing the config.

- Dependencies: `link` (the default) links the `sharedLinks` folders into the copy, about 2 s more; `install` runs a frozen
  install from the commit's lockfile; `auto` installs only when the lockfile differs from the linked one.
- An ignored file the tests need (for example `.env.test`) goes in `gates.clean.include`. Keys, tokens and other env files
  are refused.
- When the copy cannot be set up (no lockfile for `install`, a failed install, a broken worktree add), no gate command runs.
  `receive` turns that into one owner question, as for a missing program, not a fix round.
- The copy is removed when the run ends, links first and never through a link. A link that points out of the copy keeps the
  folder. A left copy (a killed run, `gates.clean.keepOnRed`) is swept by the next clean run and by `ravenseat doctor`
  after `gates.clean.sweepAfterHours`.
- In worktree mode a green run that saw ignored files or a differing lockfile prints a hint line about `gates.runner clean`.
- Tools that walk the main checkout should skip the data folder: it can hold a full copy of the repository for a while.

### Git hooks and config

A git hook, and git settings such as an alias or `core.sshCommand`, run code at the next git command, with your
credentials. The settings counted (`lib/gitExecSurface.js`): aliases, filters, `core.hooksPath`, `core.fsmonitor`,
`core.sshCommand`, `core.pager`, `pager.*`, `core.editor`, `sequence.editor`, `core.askPass`, `core.gitProxy`,
`core.alternateRefsCommand`, `gpg.program` and `gpg.*.program`, `gpg.ssh.defaultKeyCommand`, credential helpers,
`diff.external`, `diff.*.command`, `diff.*.textconv`, `merge.*.driver`, `interactive.diffFilter`,
`remote.*.uploadpack`, `remote.*.receivepack`, `uploadpack.packObjectsHook`, `mergetool.*` and `difftool.*` `cmd` and
`path`, send-email's programs, `trailer.*.command`, `submodule.*.update`, `include.path` and `includeIf.*.path`, and the
browser, man viewer and git gui tool commands. A queue agent may not set any of them with `git config` (reading is
fine), and one given with `git -c` makes a line with a push in it unreadable, so it is denied.

Automated work in the repository runs as the same user, so it can write them. The queue therefore keeps
what was last accepted (`git-surface.json` in the data folder: hook hashes and setting names with hashed values, never
the values), recorded the first time `ravenseat fill`, `start`, `resume`, `receive` or `merge` runs.

`ravenseat receive`, `ravenseat merge` and the push check compare against it before they run anything. If something differs they stop
and change nothing. **This usually means nothing is wrong**: you installed husky or lefthook, updated one, or changed a
global alias. What to do:

```
ravenseat surface                     # each difference: the full path of a hook, the file a setting comes from
ravenseat surface accept --by owner   # you made the change: one command, then run again
```

If you did not make the change, remove it (the hook file, or the setting with `git config --unset`) and run again. A
hook tool's name in the output (`looks like a hook manager`) is a hint and accepts nothing. `ravenseat doctor` warns about the
same difference. A global setting stops the queue like a local one, because a program can write that file too.

One known default never stops on its own: `diff.astextplain.textconv = astextplain` from the system config, which Git
for Windows ships and puts back after an update. It prints one INFO line and goes into the baseline as accepted by
`known-default` (the owner's last accept is kept as `previous`, and a `git-surface-accepted` row goes to the time log);
any other value, or the same value in the global file or `.git/config`, stops as before. `ravenseat doctor` compares as if
it were taken but writes nothing. `core.editor` is not on that list: a plain `git commit` without `-m` starts the editor
even without a terminal. A known limit: git finds `astextplain` on PATH when it runs it, so a program of that name
placed earlier on PATH runs instead; the check does not look at PATH.

If this is more friction than it is worth in your repository, change `gitSurface` in `queue.config.json`: `"warn"` says
the same things as a warning and stops nothing but a hook or git config written during a run of the code under test,
`"off"` compares nothing. The cost is that a hook planted by automated work can then run at the next git command, with your credentials. `ravenseat doctor` says when the check is off.

`TAMPERED` means something else: a check that ran the code under review changed these things *during* its run. That is
also your decision and never goes back to an agent as a fix round. The same two ways out apply. The limits: this detects,
it does not prevent. A change undone before the next check is not seen, a process that outlives its run can act later,
and git commands you or a script run by hand are not stopped.

### The main tree's control files

A few files in the main tree steer the orchestrator, the guards or every later session: `queue.config.json`, `.claude/`
(the settings, hooks, agents, skills and rules Claude Code loads; `.claude/worktrees/` is left out), `CLAUDE*.md`,
`.git/hooks/`, `.git/config` and the plugin's own scripts. Every override flag is denied to the queue's agents, but a
direct write to these files would get around all of them. So a queue agent may not write them in the main tree: a
Write, Edit or NotebookEdit there is denied (the write guard), and so is a shell line that names one and writes (a
redirection, `cp`, `mv`, `sed -i`, `Set-Content`, `node -e` with `writeFileSync`, `cd <main> && ...`, `git -C <main>
checkout ...`), and a `git config` or `git remote` write, which lands in the shared `.git/config`. Reading stays free:
a line of plain reads (`wc`, `cat`, `grep`, `rg`, `git log` ...) is never denied for a write word in a file name or a
pattern (`grep -rln copy CLAUDE.md`). git, sort and uniq count as plain reads only with options from a fixed list (no
abbreviations), so `sort -o`, `git diff --output=` or `git grep --open=` keep the write-word test.
The agent's own worktree copies are its own branch: free here, and the protected paths stop them at `merge`. The main
session is not affected. This is always on; `"controlFiles": { "guard": false }` is ignored.

`fill` and `start` also record a short hash of each of those files on the task (`control_fp`), and `receive` prints
`CONTROL FILES CHANGED <id>: <files>` for a change that no commit explains (a file that is tracked and clean came in
through a merge, which git log shows), with the other tracks that ran at the same time. It warns and never stops:
you or `ravenseat settings set` may have changed a file while the track ran, and the fingerprint cannot tell who did.
For `queue.config.json`, `.claude/settings.local.json` and `CLAUDE.local.md`, which git usually ignores, the start also
keeps a copy in `<data folder>/control-copies/` (one per version, the newest 40), and `receive` prints the lines that
changed. A file with a secret-like value is never copied, and its lines are never printed.
A weakened setting with no `setting-weakened` row (the config was edited outside the CLI) is logged once as
`config-changed-outside-cli`, at `receive` and in `doctor`. The fingerprint is always on; `"controlFiles": { "fingerprint": false }` is ignored.

The limits: a script file the agent wrote and then runs, a path built from pieces at run time and an unknown variable
as the folder are not read, and a process that outlives its run can act later. This guards against a misled agent,
not against a hostile process running as you: only another OS user for the agents or protection on the remote is a
real boundary (guide.md, "Guarantees and limits").

### The main session's overrides ask you (when you turn it on)

The queue's agents are denied every override flag, but the orchestrator, the main session, can pass them, and the CLI
cannot tell it from you: it only sees the flag. `approvals.ask` is **off by default**: your yes in the chat is your
word, and a dialog for each override cost more than it protected while you sit at the screen. Off, the main session
passes the overrides below and writes the control files without a dialog; the queue's agents stay denied every one of
them, and a GitHub write and a push in owner mode still ask. Turn it on (`ravenseat settings set approvals.ask on`,
no confirmation) when a track report or a document that says "the owner approved `--allow-guard`", or a compacted
session that lost what you said, is the risk you want a click against. Turning it off again asks for `--i-understand`;
the default itself is never listed as a weakened guard. With `approvals.ask` on the push guard answers with Claude
Code's own permission dialog before the main session:

- runs `merge` with an `--allow-*` or `--force*` flag (`--allow-guard`, `--allow-secret`, `--allow-unreviewed`,
  `--force-red-base`, `--force-red-gate`, `--force` on a running task and the others). When tasks are
  delivered as pull requests, a possible secret is not asked about here: it passes only when your newest line in the
  chat answers the question about that finding with "yes" or "ja" ("as recommended" when the advice is a yes). "Ok" or
  "do it" does not count, since it may be to something else, and you are asked again;
- passes `--i-understand` (a confirmed weakening with `settings set`), `--by owner` or `--by theBoard` (`resolve`,
  `approve`, `qa ok`, `resume --answer`, `edit` of a locked field, `cancel`, `unlock`), or `--set-by owner`;
- runs `surface accept`, `owner-log accept` or `helpers approve`, whose `--by` is free text;
- calls the board's API (an `X-Queue-Key` header, or the board's port on a loopback address with `/api/`);
- runs any `gh` command that is not a read (rule `gh-write`): a create, comment, edit, close, merge, review, delete,
  `secret set`, `workflow run`, `auth token`, `auth status -t`, an extension or alias, a `gh api` call that is not a
  plain GET, and gh run in a way the guard cannot read (a variable, Start-Process, xargs, a line it lost to a quote).
  Say yes only if you asked for that post. Reads stay free: `gh run|pr|issue|repo|release|workflow` list and view
  (also with `-R`/`--repo`), `gh pr diff|checks|status`, `gh search`, `gh auth status`, `gh api` GET, `gh status`,
  `gh browse`, the local `gh pr checkout`, `gh run|release download`, `gh repo clone`, `which gh`, and a commit message
  that names gh. A heredoc the guard cannot pair with its closing line leaves the line unread, so it asks. Ravenseat's own
  `--post` asks once (`outbound-github`). These two questions do not depend on `approvals.ask`: they ask with that
  setting off too (your decision, so a GitHub post never goes out unasked). In `dontAsk` and `bypassPermissions` they
  are denied. One GitHub write goes out on a yes in the chat (with `push.chatWord` on): `gh release create <tag> --verify-tag`
  for a tag that is already on the project's own remote. Your newest chat line must be a plain yes to one question that
  names the release of that tag, or your own order (`publish the release v1.2.0`). It counts once, within 30 minutes. The
  line must stand alone or right after `cd <the project's main folder> &&`, and may only have `--title`, `--notes`, `--notes-file`, `--latest`,
  `--prerelease`, `--draft` and `--repo` with the project's own repo. A file to upload, another option, another repo, or a
  title or notes with a secret or a private path holds it, and so does anything the guard cannot read. Known limits: the
  session is told to show you the title and notes, but the guard does not check that it did, `gh` reads the notes file again after the check, and a `GH_REPO` or `GH_HOST` that
  only your shell profile sets is not seen.

With `approvals.ask` off, an override still asks on a command a Permission prompts group in force lets run without Claude Code's own prompt (queueWork: `merge --allow-*` and `--force*`, `--by owner`, `--i-understand`; queueRead: `decide --apply`, `--apply-recommended`, `plan --set-by owner`, `catalog accept --by owner`). You answer once: the orchestrator adds `--owner-said "<your latest chat message, word for word>"` to the `resolve`, `decide --seen`, `plan` or `catalog` owner call, and the guard compares it with your latest message in the session transcript (case, punctuation and spacing do not matter). Each message passes one call (a second call quoting it asks), `decide --apply` and `--apply-recommended` never pass (their answers are a file or a list the model made), and the session's writes to its transcript folder or the guard's record of used messages ask, as does a shell write whose target the guard cannot read (a variable, a substitution, a wildcard or short name that could reach them) or that removes a folder above them; a paraphrase, an `ask-<n>` line or `--by theBoard` still asks. The limit: the guard reads the command line, not what runs, so a script or program that builds a path at run time, or a process outside the session, is not seen; anything you can do at the machine, the model can in principle do too. The strict option is `approvals.ask` on: every override then asks in Claude Code's own dialog and no chat line passes it.

With `approvals.ask` on, the write guard asks before the main session writes one of the main tree's control files directly with Write or Edit
(the same set as above; the plugin's scripts only when they are installed outside the project). The dialog names the
command, the task, the flags and, for a merge, the track branch's tip, never a flag's value. You answer in Claude Code
or through Remote Control. Each question is one `guard-ask` row in the time log.

With `push.mode` `owner` (the default), every push of the base branch by the main session needs your word, and the
question names the tip and the merged tasks: "push only on my word" becomes a rule instead of an instruction. With
`push.chatWord` on, your "push" in the chat is that word, and so is your plain yes right after the one question that
names the push: it counts once, for the commit you were asked about, within 30 minutes. The other modes do not ask for
your word, and only `threshold` asks about a batch under `push.minTasks`.

In every mode a plain push of the base branch also reads push-check's verdict for the tip, from push-check's own
functions. BLOCKED means that something is red (the base, the full gate, or another run or CI run on the tip or before
it), a check record cannot be read, a pre-push run you require is missing, the remote is ahead, or (not in `owner`
mode) commits outside the queue would go along. A full gate that has not run blocks nothing by itself. BLOCKED, or a
verdict the guard cannot read, holds the main session with the reason and `ravenseat push-check`, also inside a `&&`
chain, and denies any agent that reaches the push. No setting turns this off. The exception is the main session's
first push, when the remote has no base branch yet: push-check has nothing to compare with, so no verdict is read and a
red tip does not hold it. A later green run clears a red quick run on an earlier commit, unless it only ran the tests
its base commit can reach and that base already holds the red commit. On the red commit itself, such a narrowed run
clears only a red run that had the same base or a newer one. Ravenseat sees that a run was narrowed from `{base}`, from
`QUEUE_GATE_BASE` in the command text, or from a `test:changed: <n> of <total> test files` line with fewer files than
the total; a script that narrows its run in another way counts as a whole run. Known limit: a green quick run or
base check that tested only a part (narrowed to a base as above, or with a gate row skipped because the change touched
none of its `paths`) can clear an older red quick run without running the test that failed. A red full, delta or CI run
is not cleared this way. `ravenseat gates --quick` in the main checkout, on the base branch, tests everything. The verdict is for the base branch as it is before the line runs, so there is none (the same ask or deny) when the push sends a source other than the base by name
(only `main`, `refs/heads/main`, and `HEAD` or `@` while on main count; `HEAD:main` from another branch, `feat:main`
or `main~0:main` do not; a proven commit by its full sha does, see the CI proof below), when an earlier command in the same line moves a ref (`git commit`, `merge`, `reset`,
`checkout` and the like, or `ravenseat merge`), or when an agent pushes without the remote tracking ref. An agent's
base push also needs to stand alone in its line or follow only git's reading commands and `ravenseat push-check`
(`npm run release && git push origin main` is denied). With
`push.tagAsk` (on by default), `git push origin <tag>` asks instead of being denied as a branch push when the tag's
commit is already on the remote base branch. With `push.chatWord` on, your own "push" as the newest chat line, your yes
to the one question that names the tag push, or your clear order of it (`push tag v1.2.0`), lets that one tag through once
with no second question, also when the line starts with `cd <the project's main folder> &&`. Off, tag pushes are denied.
Every question here is a denial in `dontAsk` and `bypassPermissions`.

With `push.ciProof` (off by default; turning it on needs `--i-understand`), a green CI run can stand in for the local
full gate. When the tip has no green local full gate run and no delta proof, push-check and the push guard (through the same
push-check function) ask GitHub once with `gh run list --commit <tip> --repo <host/owner/repo>`, the repo read from
the URL of the push remote (a remote that is not plainly `host/owner/repo` gives no proof). Only a `push` run proves
the tip: a `pull_request` run tested the tip merged into the PR's target branch, and `gh run list` does not say which
branch that is, so it never counts (a PR aimed at another branch must not stand in for the base). For every workflow
in `push.ciProofWorkflows`, matched by workflow name, there must be a `push` run on exactly that commit, and the newest
run of each workflow file with that name and of each of the two events (`push`, `pull_request`) must be completed with
conclusion `success`: a red or pending `pull_request` run still stops the proof. Then push-check says `full gate by CI proof: CI GREEN at <tip> (<workflows>)` and the push is
READY without a local full run. A pending, skipped, neutral or failed run, a run for another commit, no run, `gh`
missing or not logged in, or a list of exactly 200 runs (the most `gh run list` is asked for, so an older red run may
be cut off) gives no proof, and push-check prints one `CI proof: not counted (...)` line with the reason;
the verdict is then the same as with the setting off. A green CI run on exactly the tip also counts over a red local
run there, so one local time-out cannot outvote it; over a red full run, push-check's line says that the local full run
was red. Changing a non-empty
`push.ciProofWorkflows` needs `--i-understand` too, since the list decides what the proof means; emptying it does not.
push-check never waits for CI, so the proof fits a commit CI has already run on, such as
the tip of a branch you pushed, not a fresh local commit: push the branch, let CI finish, then push the base. The
workflow must run on `push` for that branch; one that runs only on `pull_request` there gives no proof. Pushing the base first and waiting for CI afterwards (the CI watch) is the other way round, and leaves the remote
base red until CI is done if the run fails. Name only workflows that run at least what `gates.full` runs: the proof is
only as good as the workflow. In the push guard the call has a 4 second limit; a slow `gh` is no proof, so the push asks.

A merge can move `main` past the commit CI ran on. That commit can still go out: for
`git push origin <full sha>:refs/heads/main` from the main session, the push guard reads the verdict of that commit, as
`ravenseat push-check --to <sha>` does. The commit must be on the local `main`, be ahead of the remote one with a
fast-forward, and have a green proof of its own (CI, or a green full or delta run on it), also in a project where a missing
proof does not hold the tip. Your push word, the secret scan and the check for private files are the same, and they read
that commit; it needs the word "push", a plain yes to a question does not count here. The push must be alone on its line,
with no option and no other command before or after it (`2>&1` may follow), since an earlier command could make a ref
named like the sha, and git would send that ref. A short sha, a branch or tag name, another remote or a commit that is not on `main` is held as before.
With no `gates.full` set up there is no proof to read, so such a push is held.

The ordinary commands never ask: `merge` without an override, `receive`, `settings set` without `--i-understand`,
`resolve` without `--by owner`, and a push in `threshold` mode. If you told the orchestrator in chat to use the flag,
you still get the dialog: that second step is the proof that it was you. The board is not affected, it runs the CLI
itself.

The permission mode matters. In `default`, `acceptEdits`, `plan` and `auto` the dialog reaches you (in `auto` a hook's
question goes to you, not the classifier). In `dontAsk` and `bypassPermissions` nobody would see it, so the guard
denies instead and says you can run the command yourself in your own terminal. A run with `claude -p` and no prompt
handler denies a question by itself. `ravenseat doctor` gives an INFO line (`permission-hook`) when the project's
settings have a PermissionRequest hook whose matcher takes Bash, PowerShell, Write or Edit, since such a hook can answer
for you; it changes nothing. The limits: a script file the model writes and runs, or a hostile process running as you,
is not stopped by a dialog (guide.md, "Guarantees and limits").

### Your own Claude setup

A track runs as you, so it can write outside its worktree, also in your own Claude folder (`~/.claude`, or
`CLAUDE_CONFIG_DIR`). git never sees that folder, so no merge guard can catch a change there. `start` and `fill`
record a hash of each entry on a short list: `settings.json`, `settings.local.json`, `CLAUDE.md`,
`keybindings.json`, the plugin manifests (`plugins/installed_plugins.json`, `plugins/known_marketplaces.json`) and
the folders `agents/`, `commands/`, `skills/` and `hooks/`. `receive` compares and prints
`CLAUDE SETUP CHANGED <id>: <entries>` when one changed while the track ran, with the other tracks that ran at the same
time. It only warns, since you may have changed the setup yourself. Only hashes are stored on the task (`claude_fp`),
never content. In a JSON file, timestamp-style keys (`lastUpdated`, `updatedAt` and the like, which Claude Code
rewrites on a restart) are left out, and a change names the fields that changed (`plugins/known_marketplaces.json
(changed: market.source)`), never their values. Transcripts and the plugin cache are left out: they change all the time. `"claudeFingerprint": false`
turns it off.

See [Claude Code: where Ravenseat finds Claude's folder](../clients.md#claude-code-where-ravenseat-finds-claudes-folder) for RAVENSEAT_CLAUDE_DIR, CLAUDE_CONFIG_DIR and QUEUE_TRANSCRIPTS.
