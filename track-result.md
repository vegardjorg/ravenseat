# IN-7 track result: messages that agree

RESULT: done. 6 of 6 items built, each with a red test first, one commit per item (plus one test-list follow-up), CHANGELOG lines under Unreleased / Fixed. No push, no merge.

## Item 1 (#16): checks uses doctor's runnable check
- sha: dd25baa
- Shared function: `lib/kickstart.js unrunnableGates`, called through `cli/doctorBaseline.mjs unrunnableGates` by both doctor's gates row and `checks`. A set but unrunnable gate reads "configured, but not runnable" with the reason, never "In place", and does not count as present.
- Targeted run: kickstart, checksScan, checksCatalog, doctorBaseline (-t gate): green.
- Setting: none (the same check as doctor).
- Left: nothing.

## Item 2 (#17): capacity and now
- sha: 78062d2
- `lib/machineAdvice.js` holds the two words (CAPACITY_WORDS, NOW_WORDS) and `nowLines`. Setup (only the capacity line), show, next, machine and doctor say which number is which; when "now" is lower they say other programs (and tracks) use the memory and name the setting.
- Targeted run: machineAdvice, queueLoadLimit, loadSlots, gateQueueFlow, eventRowsCli, gateHealth: 88 passed.
- Setting: none (texts only).
- Left: the board and help keep the generic store text; not touched.

## Item 3 (#20): "remember to commit" only when git tracks or would track the file
- sha: 6a4a292
- `setup.mjs gitWouldCommit` (reuses setup's `alreadyIgnored`, git check-ignore), used by `settings set` and `mode`.
- Targeted run: settingsView, settingsCli, liteMode, setup: 144 passed.
- Setting: none.
- Left: nothing.

## Item 4 (#21): `limit <key> <value>` prints the change first
- sha: b128880
- Targeted run: queueNight, queueSilent, queueLoadLimit: 37 passed.
- Setting: none (output order).
- Left: nothing.

## Item 5 (#40): allSlotsFreeMemoryPct in `limit`, and the load wait marked at the task
- sha: fcdfc40, follow-up 030c962 (the facade name list gains allSlotsFreeMemoryFor and loadWaitText)
- show and show --full mark "ready, waiting on the load guard (free memory X %, all slots from Y %)".
- Targeted run: loadSlots, settingsRegistry, queueLoadLimit: 97 passed; queueLogicFacade: 4 passed.
- Setting: new row `limits.allSlotsFreeMemoryPct` (empty = the project's loadGuard value), registry, queue.md row. Default 40 NOT changed.
- Left: the owner decides the default; numbers below.

### Load history for the owner (the default of 40 is unchanged)
Source: the HMS gate time log, field for free memory, read only. 2967 readings at gate runs while tracks ran,
2026-10-14 to 2026-12-02, one 31.5 GB machine.

- Free memory: min 0.3 %, p10 9.5 %, p25 15.8 %, median 22 %, p75 29.3 %, p90 35.3 %, max 49.3 %.
- Share of readings below: 10 %: 10.7 %, 15 %: 22.2 %, 20 %: 41.6 %, 25 %: 60.5 %, 30 %: 76.7 %, 40 %: 96.5 %.
- Slots with maxConcurrent 3 and the hard limit 10 %:

| allSlotsFreeMemoryPct | 1 slot | 2 slots | 3 slots |
|---|---|---|---|
| 40 (default) | 60.5 % | 36 % | 3.5 % |
| 30 | 41.6 % | 35.1 % | 23.3 % |
| 25 | 31.3 % | 29.2 % | 39.5 % |
| 20 | 22.2 % | 19.4 % | 58.4 % |

Reading: with 40, the queue ran at full width in only 3.5 % of the readings. The readings are taken while tracks run, so
they already include the tracks' own memory; a lower value (25 to 30) is worth a trial on this machine, with
`ravenseat limit allSlotsFreeMemoryPct <n>` per queue, without changing the default for everyone.

## Item 6 (#34): LOW PARALLELISM names the load guard, and waits for the first fill
- sha: bcce85e
- `parallelDiagnose(queue, { load })` gives `loadLimit`; the paragraph then says "The load guard is the limit now: 1 of 3 slots (free memory 16.5 %, all slots from 40 %)" or "the machine is full, free memory 5 % (below 10 %)", with the setting, instead of "No mechanical errors". `diagnose` and `state` measure the load too.
- The orchestrator cursor records the loop's first fill (`filled`, kept for the session, reset with a new one). pulse and receive stay quiet in an active loop until then; fill always reports. A fill that starts nothing marks it only in a running loop. `measureLoad` now lives in context.mjs (measureLoadNow) so parallelWarning can use it; tracks.mjs delegates.
- Targeted run: queueDiagnose, contextGuard, queueLoadLimit, queueNoAgent, queueLogicFacade: 110 passed. Manual pulse against a temporary queue (QUEUE_FOLDER in the scratchpad): quiet before the fill mark, the load line after it.
- Setting: none (no switch needed; the cursor field is state, not a choice).
- Left: no end-to-end test of `fill` setting the mark (needs a git repo in the test); the cursor rule is unit tested.

## Item 7: settings and CHANGELOG
- Only item 5 adds a setting (`limits.allSlotsFreeMemoryPct`); items 1, 2, 3, 4 and 6 need none, as said per item above and in each CHANGELOG line.
- CHANGELOG: one line per item under Unreleased / Fixed.

## Known, not caused by this track
- queueFocusB17.test "the docs say step" fails on existing "stage" wording in finding rows in plugin/docs/queue.md.
- No full suite run (by the rules); eslint has no root config in this worktree, so it was not run.
