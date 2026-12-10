# EFF-1: cost by phase and the rework ratio

Source (data, read it first): plans/efficiency-metrics-2026-12-06.md, chapters 3 ("Kostnad til faser", the 7-step
rule), 4 and 7 (phase 1). Builds on EFF-0a (task-linked cost, session rows) and EFF-0b (the Efficiency block).

## Build
1. Every cost row gets one phase by the rule in chapter 3, in that order: orchestration (orchestrator session, net),
   review and verification (reviewer agent types), corrections (`<id>-r<N>` labels, growth after t_receive, fix tasks:
   fixes / qa_original / CI- / BASE-, whose cost is ALSO shown on their origin task), planning (plan ids, researcher /
   Plan with a task id), implementation (track / track-d with a task id), else unlinked with its reason.
   Gate time is minutes, never converted to $.
2. Rework ratio = corrections $ / (implementation + corrections) $, per class (K, D, D+, U) and in total.
3. A "where the money went" table per phase and class in the Efficiency block, and the same in `ravenseat cost`.
5. Owner 07.12 (DORA-1, from plans/se-pm-frameworks-research-2026-12-07.md section 3.4): time to restore = minutes
   from the first red verdict on a base tip to the next green tip, from the base health rows, median per 28 days.
   Then one "Delivery (DORA four keys)" row in the Efficiency block that regroups existing numbers: pushes per week
   (lib/eventStatistics.js:692), lead time, change failure rate (post-merge defects per 10 merged), time to restore.
   Prevents: a red base that blocks all merges for hours stays invisible in the numbers. Remove: never (industry yardstick).
4. Tests red first with a fixture (include one red-to-green base sequence for time to restore): the phases sum to the total minus unlinked; a fix task's cost shows on its origin;
   a reviewer of a fix round counts as review, not correction.

Reuse costPhases, fixLinks, costSection. Owned files: lib/costMeasures.js, lib/statisticsSections.js, cli/cost.mjs,
their tests. CHANGELOG one line. Targeted tests only (at most about 20 files per call; FR-27).
