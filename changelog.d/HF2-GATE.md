Fixed: the auto batch's single-task merges run with --without-fill, so no fill runs in a detached process whose output nobody reads.
Fixed: when the done step fails after a partial split, the merge exits 19 and keeps its merge state with the open items named, and `merge <id> --resume` runs the done step once they are closed.
Fixed: a gate run that waits for a gate slot keeps its evidence window open for the wait, so a green run is no longer read as tampered because it queued.
Hardened: a run file whose writer cannot be checked (the process list unreadable) is kept aside in gate-evidence.d/unverified and not read as evidence, instead of deleted; a held evidence lock gets a 2 s second look before the gate slot goes back.
Fixed: a merge whose only failed step is fill (for example a drained queue, exit 15) leaves no merge state behind; the task is done and the line says to run fill later.
Fixed: a cut-off batch merge whose landed tasks are all done or cancelled no longer blocks every merge: the next merge and tidy remove its state; one with work left names the step it stopped in and `merge --batch --resume`.
Fixed: with merge.maxTracks, a full batch that was run once and did not land no longer holds the next full batch on the same base head; batches that were all run once are not started again until the base moves.
Fixed: a gate run under `merge --wait` or `receive --wait` writes a progress line every 5 minutes into the wait's output, so a long gate run is no longer reported as STALLED.
Fixed: a fill that ends on a drained queue or a merge hold (exit 15) counts as "no new ones" in a merge, not as a failed step.
Changed: `ravenseat tidy` names a cut-off batch merge with the step it stopped in and `merge --batch --resume`.
