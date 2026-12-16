Fixed: a reviewed task taken back from a park is checked against the base but no longer synced outside resume, so its review and green gate stay on its tip and it can still merge.
Hardened: the re-entry sync never moves a branch when the worktree list cannot be read, or while a receive, merge or batch merge runs for it.
Fixed: resume saves a gone agent's uncommitted work before the re-entry check, and the fix-round plateau compares with the tip the round starts from.
Fixed: resume refuses a task an owner's park still holds (continue it first) and lifts any other park, so no round runs on released files.
Fixed: a task the queue parked itself keeps its RESUME, STUCK and IDLE lines, and still counts toward the MERGE BATCH line.
Fixed: a review task whose running agent is marked gone no longer holds a run slot.
Fixed: a fix round that never got an agent no longer keeps its task from an auto park; a continue round or a reservation that has not ended still does.
Hardened: an agent that starts after its task was auto-parked lifts the park, so it never works on released files.
Fixed: a running task whose agent is gone is marked like a review task and frees its run slot; its file claim stays whole.
