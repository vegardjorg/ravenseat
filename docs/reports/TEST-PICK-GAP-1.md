# Why the merge gates did not run the 8 tests CI found red (TEST-PICK-GAP-1)

26.12.2026. Subject: CI run 51966772672 on 37f7f8ec3 (branch `batch/2026-12-26-5`). Seven of the 8 were fixed in e68e4984a.
`pushYes.test.ts` was still red there on Linux (CI runs 51969467228 and 51971128820) and was fixed in 58362fb18 (CI run
51972043691, green).

## Answer

The picker missed nothing, because no merge gate calls it. `test-changed --gate` left the quick gate on 16.12, and the
full lint left on 19.12. What remains, for the quick gate and for every class, is `npm run test:guards`.
`queue.config.json` is not in git, so its notes are quoted here:

- `_quick`: "Owner 16.12: 'Just lints as test for all tracks. Override. We run full checks at push. And targeted after.'
  Was: lint, test:guards, test-changed --gate. Owner 16.12 later: test:guards back"
- `_quickLint`: "Owner 19.12 ('5. Yes, full'): full npm run lint left quick and byClass"
- `quick`, and `byClass` for U, K, D and D+: `["npm run test:guards"]`

The gate evidence for four of the day's merges (ADD-ONE-LINE-1, OWNER-ASK-FIX-1, PUSH-HOLDS-CUT-2, PUSH-AUTO-SECRET-1)
lists that one command and nothing else. Receive does not use the picker either: `receiveChecks.wideProbe` names it, but
with `gates.byClass` set, `probeFor` (`lib/gateClass.js` line 167) gives no probe when the class list has no such command.
The picker does run before a push, in `npm run prepush` (`package.json` line 19, `test-changed.mjs --prepush`). That mode
takes "the heavy E2E files and the heavy red-team files the unpushed batch [...] reaches" (`scripts/test-changed.mjs`, the
comment on `prepush()`; the rule is `prepushPick`).

So the 8 red tests were left to CI by design, and CI found them on the batch branch, before main. It took three red runs:
17 min for the first (37f7f8ec3), 22 min for the second (e68e4984a) and 21 min for the third (51971128820 on 6a4b14ea5,
with `pushYes` still red on Linux for `git push origin main`), then 21 min for the green one.

Recommendation: do not put the picker back in the merge gate. Move two cheap checks to the guard tests, repair one test
that cannot go red in a worktree, and leave the rest to CI. The moves and the repair are done: TEST-PICK-GUARD-1, f54f5252f.

## Each red test

"Red at" and "green at" are runs of the test file in this worktree on Windows, at the merge and at its first parent.

| Test | Made red by | Red at / green at | Why no gate showed it |
|---|---|---|---|
| `briefs.test.ts`, "S in this repo reaches a task ..." | 43a792449 (KS-S82, one more line in `docs/queue/briefs/P-project.md`) | 43a792449 / 330fb56ec | Direct commit on main, so no gate at all. Later gates run no vitest. |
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
- pushYes, with Linux read errors imitated: `AssertionError: git push origin v0.35.0: expected { decision: 'deny', …(3) } to
  match object { decision: 'deny', …(3) }`

### contextGuard: green in every worktree, red everywhere else

The whole file is green here even at 37f7f8ec3, the commit CI failed (94 of 94). The test calls `hook-after-compact.mjs`
without a `cwd` (`contextGuard.test.ts` lines 1364-1374). `inTrackSession` (`lib/ownerWait.js` line 571) then takes the
process folder, sees a linked worktree, and reads the session as a track. A track is never bound, so the expected `null`
comes for the wrong reason. The helper `hook()` in the same file already passes `cwd: folder` with a comment about this trap.

Proof: with `cwd: folder` added, the test is red at the BIND-KEEP-1 merge 9d8196bc4 with CI's error (`expected {
hookSpecificOutput: { …(2) } } to be null`) and green at its parent 03e206d4c. Tracks and local merge gates run in
worktrees, so no gate that runs this test there would have found it. e68e4984a fixed the expectation and left the trap.

### pushYes: green on Windows, red on Linux

The test puts a file where the folder `owner-said-spent` goes, and wants the push held because its use cannot be written.
`readLedger` (`lib/approval/spend.js` lines 297-309) treats only ENOENT as "no record yet". Reading a path below a file
gives ENOENT on Windows (measured) and ENOTDIR on Linux. If the file is there before the record is read, Windows passes the
read and fails the write, as the test wants. Linux already denies at the read, with another reason.

The file came too early in two places, and the first hid the second, because the test stops at its first failing command:

1. **The tag push** (`git push origin v0.35.0`). The file was placed at the second question for the data folder, which is the
   read and not the write. Red in CI run 51966772672, fixed in e68e4984a.
2. **The push of main** (`git push origin main`). The file was also placed by the `trackingDeny` stand-in, which runs before
   the read for the base branch. Red in CI run 51969467228 on e68e4984a, on Node 20 and 22. 58362fb18 places it only in
   `secretQuestion`, which runs after the read and before the write.

Red evidence for the first version: no CI run fell between the merge and 16:16, and there is no Linux here. So the test ran
on Windows with a small preload that turns ENOENT into ENOTDIR when a parent of the path is a file. At 2ee48146f 1 of 54
fails, on the tag push; at e68e4984a the same case fails on the push of main. Both give the assertion line and the held
reason CI shows. This imitates Linux for `readFileSync` only; it is not a Linux run.

The second CI run was also red in `cleanupSweep.test.mjs` on Windows: `/t1/` matched a random temp folder name. That is
chance, not a missed pick, and not one of the 8.

## What the picker would have done

`test-changed.mjs`'s own functions, run for each merge against its first parent. Seconds are the picker's estimates. "False
FULLs removed" is explained below the tables.

| Change | `--gate --unit-only` | Finds it | `--gate` (graph) | Graph, false FULLs removed | Graph finds it |
|---|---|---|---|---|---|
| KS-S82 (direct commit) | 4 files, 2 s | no | 103 files, 48 s | the same | yes, had it run |
| OWNER-ASK-FIX-1 | 77 files, 267 s | no | FULL, 2215 s | 486 files, 322 s | yes |
| UPGRADE-AUTO-1 | 9 files, 56 s | no | FULL, 2211 s | 389 files, 181 s | yes |
| ADD-ONE-LINE-1 | 81 files, 83 s | no | FULL, 2213 s | 441 files, 398 s | yes |
| PUSH-HOLDS-CUT-2 | 145 files, 338 s | no | FULL, 2215 s | 910 files, 913 s | yes |
| BIND-KEEP-1 | 16 files, 70 s | picks the file, green in a worktree | 193 files, 234 s | the same | picks the file, green in a worktree |
| TAG-YES-1 | 44 files, 26 s | picks the file, green on Windows | 850 files, 475 s | the same | picks the file, green on Windows |

Over the 41 merges from 08:08 to 16:03. The last time column prices each file by its median in the main tree's log of real
runs (`test-file-times.jsonl`), where it has one (about 9 of 10 files):

| Mode | Median per merge | Sum for the day | Sum, by measured file times | FULL picks | Red tests found |
|---|---|---|---|---|---|
| `--gate --unit-only` | 17 files, 56 s | 3,273 s (55 min) | 3,874 s (1.1 h) | 0 | 0 of 8 |
| `--gate` (graph) | 1,043 files, 2,213 s | 56,130 s (15.6 h) | 69,020 s (19.2 h) | 24 | 4 of 8, 6 if KS-S82 had been a merge |
| `--gate`, false FULLs removed | 302 files, 268 s | 14,153 s (3.9 h) | 25,050 s (7.0 h) | 2 | the same |

The 24 FULL picks are 53,124 of the 56,130 s. Two are real: the vitest config changed (c7877f4f7, e8415f9da). The other 22
come from a load with a computed path that in fact reaches only known modules:

- `lib/configSchema.js` line 61: `require(m)` over a list with one literal, `./worktreeSetup.js`
- `scripts/precheck-guards.mjs` lines 638-639: two packages of the installed vitest
- `tools/board-qa/qa.mjs` lines 121 and 374: playwright, and the files in its own `flows/` folder
- `tools/board-qa/seed-demo.mjs` line 15: `queueLogic.js`

They hide each other: with the first two followed, 11 picks are still FULL. For the last row the first three were written as
literal paths in memory and the `seed-demo.mjs` load was left out, so that row is slightly too low. No repo code was changed.

The hub rule, the facade rule and the slow list hid none of the 8. No budget cut anything.

## Causes and proposals

1. **The merge gate runs no vitest tests (all 6 merges).** Leave it. The cheap mode costs about 55 min a day and finds
   0 of 8. The graph mode as it is costs 15.6 h a day. With the false FULLs removed it would cost 3.9 to 7.0 h a day, a
   median of 4.5 to 10 min per merge, and find 4 of 8. CI finds all of them for about 20 min per run, though a red test can
   hide the next failure and cost more runs: pushYes was red in two more. This is a choice of cost, not a clear-cut one: 3.9 h is a
   quarter of what the first version of this report counted. The false FULLs are noted as a finding of their own.
2. **A direct commit on main has no gate (2 tests).** Move the two briefs cases that read this repo's own briefs from
   `briefs.test.ts` to `tests/guards/`. The commit itself still has no gate, and the next merge does not always see it: a
   clean merge reuses the tip's green gate when none of the track's files changed on main. That happened here.
   c1292428c (REVIEW-MIX-1) and 44251551d (REVIEW-2612-REST-3) both reused the gate of a tip that forked before 43a792449.
   The first gate on a tree with the bad brief was REVIEW-2612-REST-4's own, at 11:10, 20 min after the commit. So the red
   would have come in an unrelated track. That gap in the reuse stays open; closing it means a new gate run per merge.
   P, R and S use 591 of 600 tokens, so the next added line is likely to break it again.
3. **A test of this repo's own `queue.mjs` text sits in the e2e pool (1 test).** Move the case "the dispatch block of
   the real queue.mjs maps every branch" to the same guard file.
   Measured cost of 2 and 3 together: the guard file at f54f5252f takes 0.15 and 0.27 s in two runs of `node --test`, its
   process start included.
4. **A test that cannot fail in a worktree (1 test).** Add `cwd: folder` to the `after()` helper in
   `contextGuard.test.ts`. One line, no more files and no more seconds. With it the test is red at 9d8196bc4, the merge that
   broke it, and green at e68e4984a, where the expectation is fixed. BIND-KEEP-1 changed that test file, so a track's own
   targeted run of it would then have been red.
5. **Linux only (1 test).** Leave it to CI. No gate on this PC runs Linux.
6. **A changed text or rule that a distant test expects: pluginFetch, queueFocus, queueBoardDecideRefresh (3 tests).**
   Leave them to CI. Only the graph pick finds them, for 322, 398 and 913 s with the false FULLs removed.

Proposals 2 and 3 would have shown 3 of the 8 in the gate, for about 0.2 s per gate run. Proposal 4 shows a fourth
(contextGuard) before CI only when the track runs that file itself, because the gate still runs no vitest. Together they
move two checks and correct one. No rule, setting or question is added. Done in TEST-PICK-GUARD-1 (f54f5252f, on main).

## How it was measured

- Red and green: `git switch --detach <commit>`, then `npx vitest run <file>`. For testChanged and the
  contextGuard probe only the named case ran.
- Picks: `unitOnlyPick`, `selectTests`, `slowSkips`, `withoutRedteam`, `withConsistency` and `pickSeconds`, with file
  texts from git. The red-team files a raise path adds were left out, so `--unit-only` costs slightly more than shown.
- The estimates use the slow list and file sizes, with the picker's default number of forks. The column by measured file
  times uses medians from earlier runs. No picked set was run as a whole to check either.
- Gate reuse: the `REUSED TIP EVIDENCE` lines in the merge logs of REVIEW-MIX-1 and REVIEW-2612-REST-3 and -4.
