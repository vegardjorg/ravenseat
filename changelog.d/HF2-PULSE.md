Fixed: a running track whose track-result.md is not a delivery (a heading first, status=BLOCKED, a draft) no longer holds its slot with no line: pulse-check names the report in its SILENT or ENDED line with the next step, and it still never counts as a delivery.
Fixed: a receive the pulse or the stuck sweep starts records the tips it gates, as a manual receive does, so a later receive on a moved tip stops it instead of stopping on ALREADY RECEIVING.
Fixed: the end of an automatic receive reads the task as queue.json has it now, so a receive that ended after the pulse read the queue is no longer marked failed.
Changed: run --once no longer runs a pulse-check step whose output nobody read; its automatic receive, fix and batch steps and its RUN notices stay with the orchestrator's pulse.
Fixed: a pulse-check run from a track worktree shows the RUN lines without marking them said, and the IDLE and MERGE BATCH lines read the queue after the tick's own park and continue steps.
