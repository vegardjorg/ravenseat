# Why the merge gates did not run the 8 tests CI found red (TEST-PICK-GAP-1)

26.12.2026. Subject: CI run 51966772672 on 37f7f8ec3 (branch `batch/2026-12-26-5`), fixed in e68e4984a.

## Answer

The picker missed nothing, because no merge gate calls it. Since 16.12 the quick gate and every class gate is only
`npm run test:guards` (`queue.config.json` lines 18-33, owner decision: "We run full checks at push. And targeted
after."). The gate evidence for four of the day's merges (ADD-ONE-LINE-1, OWNER-ASK-FIX-1, PUSH-HOLDS-CUT-2,
PUSH-AUTO-SECRET-1) lists that one command and nothing else. `scripts/test-changed.mjs` is only used as receive's
`wideProbe`, which lists files and runs none.

So the 8 red tests were left to CI by design, and CI found them on the batch branch, before main. The run took 17 min.

Recommendation: do not put the picker back in the merge gate. Move two cheap checks to the guard tests, repair one test
that cannot go red in a worktree, and leave the rest to CI.

## Each red test

"Red at" and "green at" are runs of the test file in this worktree on Windows, at the merge and at its first parent.

| Test | Made red by | Red at / green at | Why no gate showed it |
|---|---|---|---|
| `briefs.test.ts`, "S in this repo reaches a task ..." | 43a792449 (KS-S82, one more line in `docs/queue/briefs/P-project.md`) | 43a792449 / 330fb56ec | Direct commit on main, so no gate at all. The next merge gates run no vitest. |
| `briefs.test.ts`, "G, V and S in this repo ..." | the same | the same | the same |
| `pluginFetch.test.ts` | 42e3ed843 (OWNER-ASK-FIX-1, `lib/ownedFilesAdd.js` `TRACK_SECRET_FILE`), merge 6bb384e5a | 6bb384e5a / 841653af7 | The gate runs no vitest. |
| `scripts/__tests__/testChanged.test.mjs` | 3860ef119 (UPGRADE-AUTO-1, a new top-level `if` in `queue.mjs`), merge ed5f6fbf4 | ed5f6fbf4 / 9d8196bc4 | The gate runs no vitest. |
| `queueFocus.test.ts` | 888859539 (ADD-ONE-LINE-1, the short add warning), merge 6ad7960c4 | 6ad7960c4 / 50e1cf177 | The gate runs no vitest. |
| `queueBoardDecideRefresh.test.ts` | 40d47f9a4 (PUSH-HOLDS-CUT-2, the Off text of `push.prepushRequired`), merge 7cfe9d56b | 7cfe9d56b / fa5d2cf1a | The gate runs no vitest. |
| `contextGuard.test.ts` | 9c760c16f (BIND-KEEP-1), merge 9d8196bc4 | see below | The gate runs no vitest, and the test cannot go red in a worktree. |
| `pushYes.test.ts` | 2ee48146f (TAG-YES-1 fix round 1, the test itself), merge a63731b93 | Linux only, see below | The gate runs no vitest, and the test is green on Windows. |

The error lines of the runs at the red commits:

- briefs: `AssertionError: expected [ 'S', 'P' ] to deeply equal [ 'S', 'P', 'R' ]`
- pluginFetch: `AssertionError: expected [ 'prod.env' ] to deeply equal [ '.git-credentials', '.pgpass', …(1) ]`
- testChanged: `AssertionError: expected [ …(4) ] to deeply equal [ …(2) ]`
- queueFocus: `AssertionError: expected 'WARNING: EX-4: 3 warnings: depends on…' to match /EX-4 depends on EX-1, which waits on …/`
- queueBoardDecideRefresh: `AssertionError: off: expected 0 to be greater than 0`

### contextGuard: green in every worktree, red everywhere else

The whole file is green here even at 37f7f8ec3, the commit CI failed (94 of 94). The test calls `hook-after-compact.mjs`
without a `cwd` (`contextGuard.test.ts` lines 1364-1374). `inTrackSession` (`lib/ownerWait.js` line 571) then takes the
process folder, sees a linked worktree, and reads the session as a track. A track is never bound, so the expected `null`
comes for the wrong reason. The helper `hook()` in the same file already passes `cwd: folder` with a comment about this trap.

Proof: with `cwd: folder` added, the test is red at the BIND-KEEP-1 merge 9d8196bc4 with CI's error (`expected {
hookSpecificOutput: { …(2) } } to be null`) and green at its parent 03e206d4c. Tracks and local merge gates run in
worktrees, so no gate that runs this test there would have found it. e68e4984a fixed the expectation and left the trap.

### pushYes: green on Windows, red on Linux

The test puts a file where the folder `owner-said-spent` goes, at the second question for the data folder. That second
question is the read of the spent record, not the write. `readLedger` (`lib/approval/spend.js`) treats only ENOENT as
"no record yet". Reading a path below a file gives ENOENT on Windows (measured) and ENOTDIR on Linux. On Windows the read
passes and the write fails, as the test wants. On Linux the read itself denies, with another reason.

The Linux half is read from the code and CI's log. It was not run here, and no CI run fell between the merge and 16:16, so
"red from its first version" is a conclusion, not a measurement.

## What the picker would have done

`test-changed.mjs`'s own functions, run for each merge against its first parent. Seconds are the picker's estimates.

| Change | `--gate --unit-only` | Finds it | `--gate` (graph) | Finds it |
|---|---|---|---|---|
| KS-S82 (direct commit) | 4 files, 2 s | no | 103 files, 48 s | yes, had it run |
| OWNER-ASK-FIX-1 | 77 files, 267 s | no | FULL, 2215 s | yes |
| UPGRADE-AUTO-1 | 9 files, 56 s | no | FULL, 2211 s | yes |
| ADD-ONE-LINE-1 | 81 files, 83 s | no | FULL, 2213 s | yes |
| PUSH-HOLDS-CUT-2 | 145 files, 338 s | no | FULL, 2215 s | yes |
| BIND-KEEP-1 | 16 files, 70 s | picks the file, green in a worktree | 193 files, 234 s | picks the file, green in a worktree |
| TAG-YES-1 | 44 files, 26 s | picks the file, green on Windows | 850 files, 475 s | picks the file, green on Windows |

Over the 41 merges from 08:08 to 16:03:

| Mode | Median per merge | Sum for the day | FULL picks | Red tests found |
|---|---|---|---|---|
| `--gate --unit-only` | 17 files, 56 s | 3,273 s (55 min) | 0 | 0 of 8 |
| `--gate` (graph) | 1,043 files, 2,213 s | 56,130 s (15.6 h) | 24 | 4 of 8, 6 if KS-S82 had been a merge |

FULL comes from a computed `import()` or `require()` in `scripts/precheck-guards.mjs` or `lib/configSchema.js`. The hub
rule, the facade rule and the slow list hid none of the 8. No budget cut anything.

## Causes and proposals

1. **The merge gate runs no vitest tests (all 6 merges).** Leave it. The cheap mode costs about 55 min a day and finds
   0 of 8. The mode that finds them costs more than half a day of machine time. CI finds all 8 in 17 min per batch.
2. **A direct commit on main has no gate (2 tests).** Move the two briefs cases that read this repo's own briefs from
   `briefs.test.ts` to `tests/guards/`. The commit itself still has no gate, but the next merge gate goes red (here
   c1292428c, 3 min later). Measured cost: 20 ms for loading and one check, plus the start of one node process (not
   measured). P, R and S now use 591 of 600 tokens, so the next added line is likely to break it again.
3. **A test of this repo's own `queue.mjs` text sits in the e2e pool (1 test).** Move the case "the dispatch block of
   the real queue.mjs maps every branch" to the same guard file. Measured cost: 37 ms.
4. **A test that cannot fail in a worktree (1 test).** Add `cwd: folder` to the `after()` helper in
   `contextGuard.test.ts`. One line, no more files and no more seconds. Tried on e68e4984a: green. BIND-KEEP-1 changed
   that test file, so a track's own targeted run of it would then have been red.
5. **Linux only (1 test).** Leave it to CI. No local gate on this PC can find it.
6. **A changed text or rule that a distant test expects: pluginFetch, queueFocus, queueBoardDecideRefresh (3 tests).**
   Leave them to CI. Only the graph pick finds them, and it was FULL for all three.

Proposals 2, 3 and 4 would have shown 4 of the 8 before CI for under 0.1 s of checks per merge, plus one process start.
They move two checks and correct one. No rule, setting or question is added. Follow-up task: TEST-PICK-GUARD-1.

## How it was measured

- Red and green: `git switch --detach <commit>`, then `npx vitest run <file>`. For testChanged and the
  contextGuard probe only the named case ran.
- Picks: `unitOnlyPick`, `selectTests`, `slowSkips`, `withoutRedteam`, `withConsistency` and `pickSeconds`, with file
  texts from git. The red-team files a raise path adds were left out, so `--unit-only` costs slightly more than shown.
- The estimates use the slow list and file sizes, not measured medians, and no picked set was run to check them.
