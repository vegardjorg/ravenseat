Fixed: a parked task whose worktree holds only its own track-result.md is brought up to date on its way back; the advice for a worktree with real changes no longer says to commit the report.
Fixed: `merge --batch` names the next step for a task back from a park with a conflict (`ravenseat resume <id> --reason fix`).
Fixed: a fix round the queue reserves for a task someone picked clears `picked_by`, so its next delivery and the monitor see the task again.
Fixed: the stuck sweep puts a first start that no agent took back to waiting once (no commits, no report, no or an empty worktree), so it no longer holds a run slot.
Fixed: a park whose end time has passed is lifted with the re-entry check, so its branch is brought up to date before the next round.
