# Review, fix rounds and continuation

Part of the `parallel-wave` skill. Read it when `receive` has printed reviewers, when findings come back, or when a
track delivers PARTIAL.

## Review

- Fixed reviewers per class: K none, U none, D one, D+ two (`reviewers` in `queue.config.json`, default `reviewer`
  and `reviewer-security`). The class is the floor. Helper agents add to it when they are on and hit (`helpers`;
  `ravenseat helpers` lists them; by default the challenger for U and `bug`, design for `visual`, and `reviewer-light`
  for K when the project has no gates or no CI). Start exactly the reviewers `receive` prints; the package says why
  each helper was chosen.
- The review package is made by `ravenseat receive` BEFORE merging (afterwards the diff is empty): `00-package.md`,
  `diff.patch`, `files/` (changed files in full), `trackReply.md`, `trackReport.md`, `handover.md`, `mission.md`.
- Fixed lines: a track's last answer starts with `RESULT status=… branch=… head=<sha> commits=… gates=… ownerQuestions=…`, a
  reviewer's with `FINDINGS H=… M=… L=…`, then one `FINDING` line per finding. `receive` and `set done` read them.
- Fix rounds by severity: HIGH always gives a fix round. MEDIUM you fix yourself at merge when small and mechanical,
  otherwise a fix round. LOW never triggers a round alone; "safe to defer" becomes one follow-up task.

## Fix round and continuation

- `ravenseat resume <id> --reason fix` decides. `CONTINUE <id>`: the agent that delivered is still warm (active within
  `fixRound.continueWithinMin`, default 60 min, context under 200k); send the SendMessage line it prints, with only the
  fix brief, and start no new agent. If that agent cannot be reached, `--new-agent` gives a new one for the same round.
- Otherwise, and always on PARTIAL (`--reason context`): a NEW `track` agent with a narrow mission: track block
  `=====<ID>-r<N>=====` with `BRANCH: queue/<ID>`, the findings with file:line, the gates, and a pointer to the
  original mission (`mission-<id>.md`) instead of its text.
- The review after a fix round gets only the new commits and the previous findings (`receive --full-review` for all).
- The branch must be free (`git worktree list`; `git -C <old worktree> switch --detach`).
- The new agent starts with `ravenseat prepare-track <ID>-r<N> --branch queue/<ID> --continue …`: takes the branch
  over with `git switch`, no reset. Never `prepare-track` without `--continue` for a fix round.
- In the queue, `ravenseat resume <id> --reason fix|context [--findings-file <file>] [--from <reviewer,...>]` writes
  that mission (`prompt-<id>-r<N>.md`, N = the next free round) and prints the agent message. The fix round writes its
  track-result.md in `<scratch>/<id>-r<N>/`, where `ravenseat deliveries`, the pulse and `ravenseat receive` find it.
