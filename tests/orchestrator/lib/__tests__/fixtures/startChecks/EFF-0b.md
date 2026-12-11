# EFF-0b: an "Efficiency" block in the board's statistics, from numbers Ravenseat already computes

Source (data, read it first): plans/efficiency-metrics-2026-12-06.md, chapters 1, 2 and 7 (phase 0), and
plans/stats-vurdering-2026-11-18.md (the statistics plan: Efficiency is a block in the existing statistics, not a new
tab). Owner 06.12: priority 1 is the tracking and getting it into the statistics UI.

## Build
1. One "Efficiency" block in lib/statisticsSections.js (and the board's statistics view) with, for a window (default
   28 days, the same window control the statistics already use):
   - cost per accepted task (both variants cli/cost.mjs about :283-323 computes; perMergedChange, costEstimate.js
     :17-21), first-pass acceptance and right first time (eventStatistics.js about :241, :579-597), lead time
     (queueStatistics.js :9-12), orchestration overhead (orchestrationOverhead; shows "no session rows yet" when 0),
     owner interventions per task (eventStatistics.js :39-51), reviewer hit rate, the build/review/fix split
     (costMeasures.js :15-25, breakdown) and the UNLINKED share as its own line (never spread over the others).
   - $ labelled "at list price", with tokens next to it (owner question 4, recommended).
2. Move any computation that today lives only in cli/cost.mjs into a lib function both use, so the board and
   `ravenseat cost` never disagree (one source). Each number has a one-line "?" help that says how it is computed and
   when it is an estimate.
3. Empty, loading and error states; keyboard and screen reader labels; light and dark mode (the board's design system).
   No dev server: deliver a QA list for the owner (label visual).
4. Tests red first: the block from a fixture times.jsonl/queue.json gives the expected numbers (including an unlinked
   share and zero session rows); cost CLI and board block agree on the same fixture.

Owned files: lib/statisticsSections.js, the board statistics UI files, cli/cost.mjs (moving code out only), new or
existing lib statistics helpers (eventStatistics.js, queueStatistics.js, costEstimate.js read-only unless a function
must be exported), and their tests. Do NOT touch lib/timeCost.js, hook-time*.mjs, statusline.mjs, lib/eventRows.js or
cli/doctor.mjs (EFF-0a owns them). README is ON HOLD. CHANGELOG one line. Targeted tests only through
`ravenseat heavy -- npx vitest run --maxWorkers=2 <files>` (at most about 20 files per call; FR-27).
