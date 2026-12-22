# Lite mode (`ravenseat mode` says lite)

Part of the `parallel-wave` skill. Read it when `ravenseat mode` says lite.

The owner chose the core loop only. Every task is class K (one `track` agent, no fixed reviewer), and the order is
the order added (`--priority` moves a task). The loop is: `ravenseat fill --scratchpad <scratch>` and start every agent it
lists in the same turn; on a delivery `ravenseat receive <id>`, then `ravenseat merge <id>`; owner questions as in
"Fixed rules" of the skill (one chat line each with a recommendation, never a blocking dialog; `ravenseat resolve`). Skip
the batch queue check, reprioritising, plan entries, focus, follow-up entries, `external` and cost reports. The fixed
rules of the skill (push in batches, pathspec commits, no dev servers) and the fix-round rules
(`review-and-fix-rounds.md`) still apply. Owner rules and short notes go in handover.json (ravenseat handover rule|note); everything else is in queue.json. New work from tracks goes in
with `ravenseat add "<title>" --mission "<text>"`. When a round ends with only owner items left and no agent running,
start `ravenseat wait` in the background (step 7 of the loop) so a board answer starts the next round.
