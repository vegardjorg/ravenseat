# Work outside the queue and the push check

Part of the `parallel-wave` skill. Read it when reprioritising, before a push, and when the owner says "push".

## Work outside the queue

- `ravenseat external` (read only): commits on the base branch that are not queue merges and lack the trailer,
  branches and worktrees outside `queue/*`, uncommitted files in the main tree, and collisions with owned files. Run
  it when reprioritising and before push. A match (an external commit mentions a waiting task) is a proposal:
  `ravenseat external accept <id> <sha>`, never automatic. Register outside work with
  `ravenseat external add --name "<session>" --files <…>`.
- `next`/`start` skip tasks that own an uncommitted file in the main tree.

## Push check

- **Mode `per-merge`:** nothing below is yours to run. The code pushes the base after each merge and prints a held push
  with its reason. Never push, ask or wait for a word; go on with the queue. One exception: a push held on a possible
  secret names a `git push --dry-run` line. Run it (it sends nothing), show the owner the findings, and run it again
  with their answer as the guard says. If they take the answer back, run it at once without the reading: every
  `git push` command removes the kept answer unless it carries it. What holds a push: `docs/queue/configuration.md`,
  "The three push modes". The rest of this section is for `owner` and `threshold`.
- **Push check** before every push: `ravenseat push-check`. In mode `threshold` push when the verdict line says READY or
  LARGE (BLOCKED = never push, NOT YET = keep collecting). Exit 2 there: external commits: ask the owner (take everything /
  push only the queue's part when a safe cut point is printed / wait). History is never rewritten.
- **Mode `owner`:** push when the owner has said "push". The word covers a missing or old proof: the push says so in one
  line. BLOCKED on a red or unread check asks once: put the question from the held line to the owner, and after a plain
  yes run the same command again. A bare "push" sends the local base. Another branch, or a commit that is not on the local
  base, goes only when the owner's line or the question names it, once. A possible secret, a forced or deleting push, a
  remote that is ahead, and a wait or stop from the owner hold it.
- In mode `threshold` a push needs a green `ravenseat gates --full` run in the main checkout on the tip with no uncommitted changes, or,
  when only tests and docs changed since the last full run, a green `ravenseat gates --delta` there (BLOCKED
  otherwise; the BLOCKED line names the one to run). A red full run has already rerun its failing test files once on
  the same commit (green then is green, with a FLAKY line naming them); when it stays red, fix the files it names and
  prove the fix with `gates --delta` (tests or docs only) or `--full` (any other change). Never start a new full run
  just to see whether a red test was flaky.
- With `push.ciWatch` on (push-check prints the line), start `ravenseat push-check --watch-ci <sha>` with
  `run_in_background` right after the push and go on with the loop: exit 9 = a check failed (the fix task
  `CI-<sha7>` is in the queue and the base is red), 0 = green or an owner question (`ci-<sha7>-infra`, nothing
  frozen), 10 = timeout (start it again later). Local gates stay the rule; the watch is a safety net.
- When push-check prints an `Issues` or `PR` line (issues.onPush, push.pr; both off by default), run the preview
  (`ravenseat issues report`, `ravenseat pr`) after the owner's push and show it; `--post` only on the owner's word.
