# Compact, do not rotate; emergency rotation

Part of the `parallel-wave` skill. Read it near 300k context, after a compaction, or when the session has hung.

## Compact, do not rotate

The orchestrator session is compacted instead of rotated: the token cost is about the same, while rotation costs the
owner work, and running agents belong to the session that started them. At about 300k context `hook-context.mjs`
offers a ready `/compact` line (the PreCompact hook adds the focus). Finish the current step first. After compaction
`hook-after-compact.mjs` injects a resume instruction, the queue state from queue.json and the handover from
`<dataFolder>/handover.json`; resume without waiting. Save an owner instruction to remember at once with
`ravenseat handover rule "<text>"` and a short-lived item the queue cannot show with
`ravenseat handover note "<text>" --until <date>`: decisions go to a file at once, that is the quality guard for
compaction. There is no free-text note to keep (handover-ongoing.md is retired). At about 350k the hook sets wind-down (no new starts, exit 6) until the owner compacts.

## Emergency rotation

Emergency rotation (the session has hung or is broken) needs no quiet window. The new session adopts the tracks that
run: track-result.md with the RESULT line on top is the delivery signal, `ravenseat orchestrator pulse` prints
`NEW DELIVERY (track-result.md)` for it without a `<task-notification>`, and `ravenseat resume` starts fix rounds with
a new agent on the same branch. Stop the old session first, so two orchestrators do not receive and merge the same
track.
