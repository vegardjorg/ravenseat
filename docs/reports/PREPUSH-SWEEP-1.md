# PREPUSH-SWEEP-1: early full check of main

Three test files are red on the checked commit. Two are old tests, and main already has a fix for both. One is a real
fault, seen on a busy PC: an Antigravity or Codex push can be denied because its check runs out of time. AGY-PUSH-BUDGET-1
fixes it.

This is not proof for a push. It covers one commit, and main has moved on since.

- Commit checked: `cf4cb590328ea607057857242b4ac4579d90b321` (tip of main on 27.12.2026, 22:04)
- Run on 27 and 28.12.2026, on Windows, with other agents building on the same PC (CPU 74 to 100 % busy at the start of most runs)

## What ran

Git has 1155 test files: 1052 in the suite, 70 guard tests and 33 red team files. All of them ran. A script compared the
suite's result files with git: 1052 of 1052 ran, 0 left out. The low-risk end-to-end files that a local full run leaves
out were turned on (`RAVENSEAT_FULL_E2E=1`), as in CI.

| Step | Files | Result |
| --- | --- | --- |
| `npm run lint` | all | green, 0 errors, 128 warnings |
| guard tests | 70 | green, 287 passed, 1 todo |
| consistency phase | 4 (also in the suite) | green, 133 passed |
| unit | 719 | green, 18729 passed, 4 skipped |
| end-to-end, several tests at once | 5 | green, 152 passed |
| end-to-end 1/8 | 43 | **1 red file**, 2 of 1201 tests |
| end-to-end 2/8 | 40 | green, 626 passed, 2 skipped |
| end-to-end 3/8 | 39 | green, 762 passed |
| end-to-end 4/8 | 39 | green, 579 passed, 4 skipped |
| end-to-end 5/8 | 43 | green, 1124 passed, 1 todo |
| end-to-end 6/8 | 39 | **1 red file**, 1 of 798 tests |
| end-to-end 7/8 | 43 | all 1250 tests passed, but the run ended red on 2 vitest worker timeouts |
| end-to-end 8/8 | 43 | **1 red file**, 1 of 1424 tests |

The portions add up to 1053, because `lintGuards.test.ts` ran both as a unit file and as an end-to-end file.

## Red files

### 1. A push from Antigravity is denied when the PC is busy: real fault

- File: `tests/orchestrator/lib/__tests__/antigravityBridge.e2e.test.ts`, line 339, the AGY-PUSH-CHAT-1 test.
- Runs: red in the portion, red alone, and red twice more with only this test. CPU was 82 to 99 % busy in all four.
- Error: `expected 'push-guard: The push guard could not …' to contain 'own "push" in this chat'`. The answer it got
  says "the push guard ran out of time".
- Cause: the push guard has 6 s on Antigravity and on Codex, which uses the same `BUDGET_MS`
  (`lib/clients/antigravity/policyAntigravity.js`), and 25 s on Claude. The tests' own time limits grow on a busy PC, but
  this one does not. The 6 s were gone in the git calls that find what the push would send, before the secret scan
  started. Measured in a tiny repo on this PC: one git call took 124 to 159 ms, and the scan (gitleaks) 2.7 and 3.2 s.
  The scan comes on top.
- Effect: the test failed where the guard should ask for the owner's "push". From the code, a push the owner has approved
  meets the same limit and is denied. Not tried in a live Antigravity session.
- It fails closed only while the guard answers before the hook's own limit (10 s). Antigravity lets a hook that is
  stopped there through, so a longer budget under an old 10 s hook could let a push out unchecked.
- The test is green on a calmer PC (28.12.2026).
- From: the 6 s came with `59ee0a8c7` (AGW-POLICY-HOST-1, 22.12), the test with `4089b48ca` (AGY-PUSH-CHAT-1, 27.12).
- Fix (AGY-PUSH-BUDGET-1): 11 s for the guard, 13 and 14 s for the bridge, 20 s for the Antigravity hook. The Codex hook
  keeps its 15 s, above them all, and the Codex bridge has 12 s (was 4 s, which could throw away a later answer). The hook command now says its limit (`--timeout 20`). An Antigravity hook installed
  before that has no such word and keeps 6, 8 and 9 s: a slow push is still denied there, and the answer names the setup
  command that gives it more time.
- Task: none had it when this was written. Proposed as AGY-PUSH-BUDGET-1.

### 2. The Routing tab: old test, fixed on main

- File: `tests/orchestrator/lib/__tests__/boardPlugins.test.ts`, lines 243 and 296 (2 tests).
- Runs: red in the portion and red alone.
- Errors: `expected [ …(2) ] to deeply equal [ …(3) ]` and `expected '' to match /^Antigravity cannot be chosen now: .*…/`.
- Cause: `f8429761c` (AGY-XREVIEW-RUN-1, 27.12) let Antigravity do reviews and gave it a note of its own. The tests still
  expected no note, and a refusal.
- Smallest fix: let the note filter accept Antigravity's note, and give the refused client a reason of its own.
- Task: REL-SMALL-1 (done), commit `8ffb228a1` on main. I read its title and did not run it.

### 3. The new task field `machine`: old test, fixed on main

- File: `tests/orchestrator/lib/__tests__/queueBatch.test.ts`, line 735 (1 test).
- Runs: red in the portion and red alone.
- Error: `expected [ 'acceptance', 'added_at', …(160) ] to deeply equal [ 'acceptance', 'added_at', …(161) ]`; the
  missing name is `machine`.
- Cause: `36acab5df` (MACH-START-1, 27.12) added the field and did not place it in the test's list.
- Smallest fix: name it among the fields a pack drops. It is set when a run starts, so a waiting task should have none.
- Task: MACH-START-1, commit `536787e6f` on main. I read its title and did not run it.

## Red team

No red team test failed. Two of the three runs still ended red, on vitest worker timeouts.

| Step | Files | Result |
| --- | --- | --- |
| `npm run redteam` | 6 (also in the next step) | green, 39 passed |
| `npm run redteam:all` | 26 | 219 passed, 1 skipped; ended red on 1 worker timeout |
| `npm run redteam:weekly` | 7 | 17 passed; ended red on 2 worker timeouts |

`redteam:all` leaves out the seven weekly files, so they were run as well to cover the whole folder.

The worker timeouts read `[vitest-worker]: Timeout calling "onTaskUpdate"`: a test process could not report to vitest in
time. No test failed with them. The verdict is slow PC, also for end-to-end 7/8. These runs were not repeated.
`scripts/test-phases.mjs` runs the main suite once more by itself for this error. The red team commands do not, so the
same thing can turn the last check red on a busy PC.

## Smaller things seen on the way

- `queueClient.test.ts`, the doctor test REL-SMALL-1 was made for, was green here.
- `vitest --shard=1/8` on the whole suite stops with an error, because the group that runs several tests at once has only
  5 files. CI uses 3 shards and is not affected.
- The hint to run `ravenseat heavy -- NAME=value npx vitest ...` does not work on Windows. The variable must stand before
  `ravenseat`.
- The pulse reported end-to-end 1/8 as silent for 26 minutes. Its log had been written seconds before I looked, and 10
  files were done. No test hung.
