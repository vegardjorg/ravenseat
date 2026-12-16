Hardened: the auto park labels `auto-unblock` and `autonomy` can no longer be written by hand: `park`, `edit-many`, the board's park and `resolve --by` on a checkpoint or triage question refuse them, in any case and with spaces.
Fixed: a legacy autonomy park whose proof key fell out of auto-transitions.json is continued by the pulse and on resolve once every question it waits on is answered, instead of staying parked.
Fixed: an auto park at a fix-round cap continues once the owner answers the cap question.
Fixed: a hand `continue` or board continue of an auto park is not parked again by the next pulse while the same wait is open; it is parked again when the wait changes, after a resume or delivery, or after 24 h, and an AUTO-PARK SKIPPED line names the files it keeps.
Fixed: the board's continue (edit-many `parked: null`) of a review task now runs the continue claim check: a file another task holds gives a WAITS line and a reclaim, so two tasks never own one file.
