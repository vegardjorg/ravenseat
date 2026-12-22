Fixed: a clean worktree that still has a task's branch checked out no longer stops the task's next start: `prepare-track`, `set <id> waiting` and `release` free it and name it; one with changes, and the main checkout, is left alone with its path.
Fixed: `ravenseat wiring --apply` goes on putting the other files back when one cannot be restored after a failure, and names that file.
Fixed: the shell check no longer asks about an `=` inside a temp path or an npm scope such as `@org/pkg`.
Changed: `ravenseat edit` names the test files that import an owned source file and are not owned, as `add` does.
Hardened: the precheck counts a guard test run only when its exit code cannot be hidden by the rest of the line.
