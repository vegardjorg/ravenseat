# CIW-1: a green CI watch clears the red base it set (FR-28)

Incident 06.12: CI on main at 3541b08 was red once (flaky ownerWait test), the failed jobs were rerun green, and
`ravenseat push-check --watch-ci 3541b08` printed "CI GREEN", but scripts/.queue/base-health.json kept
`status: red` with `note: "ci watch: CI red at 3541b08"`, so `ravenseat merge` refused every track
(cli/baseHealth.mjs mergeAllowed) until `--force-red-base`.

## Build
1. In cli/ciWatch.mjs, the green path: when the current base entry is red at the same tip AND was set by the CI watch
   (note starts "ci watch:"), record a green verdict for that tip (recordVerdict ok:true, note "ci watch: CI green at
   <sha7> (rerun)"). Never clear a red set by the local base gate or a merge (those need a local green run).
2. The open fix task CI-<sha7> is settled as the green verdict already does for base fix tasks (settleFixTask); say so in
   one line.
3. Tests red first (lib/__tests__ or cli tests with a fake gh): red by watch then green by watch at the same tip gives
   green and lets merge through; red by the local gate then green by watch stays red.
CHANGELOG one Fixed line. Targeted tests only (at most about 20 files per call; FR-27).
