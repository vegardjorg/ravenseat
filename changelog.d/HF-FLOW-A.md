Fixed: an auto batch that meets a merge hold set while it runs stops before the next merge and runs again after the hold.
Fixed: while merges are held, pulse-check shows idle and jammed review tasks whose next step is a merge as plain lines, so they no longer wake the session for a merge that would wait.
Fixed: a jammed, unmerged partial delivery that merge would stop on now points at a context round, not at merge.
Changed: pulse-check names a held task that blocks waiting work, with the unhold command, once per state.
Changed: pulse-check names a task back from a park with a merge conflict and no agent, with the fix round to start, once per state.
Changed: `wait --pulse` takes over from a plain waiter, and ALREADY WAITING names the waiter's mode and the next step.
