Changed: `ravenseat wiring <task> --apply` runs the project's eslint on the files it changed before it commits; a line that breaks lint is taken back and named with its W id.
Fixed: a class U track's plan files are written to its scratchpad folder and copied to the main tree's `plans/` at receive, so they are no longer lost with the worktree.
Hardened: the branch delete after a merge keeps a branch named in `productionBranch` or `excludeBranches`, as tidy does.
