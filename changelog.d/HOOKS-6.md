Fixed: `merge --batch` now runs your before.merge hooks for each task and leaves out a task they stop, and a hook that crashes or blocks no longer approves, grants, answers or pushes anything.
