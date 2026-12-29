---
id: D-0004
title: Two-way sync with GitHub issues or other trackers
status: proposed
kind: not-building
keywords: ["two-way sync", "issue sync", "issues as source of truth", "webhooks", "GitHub webhook", "Linear", "Jira", "GitLab issues", "tracker integration"]
revisit: a user team asks for shared visibility without the board
source: plans/trailhead-gsd-skills-vurdering-2026-11-20.md
supersedes: null
plan: null
---
The queue is the source of truth. Reading one way is wanted: open issues come in from several sources (GitHub, and
plugins that are on), by hand or on a timer that is off by default, and become a plan or a task only when the owner
picks them and approves. They go out only as the opt-in, previewed writes (`issues report`, `pr`,
`release-notes --github`) or through a tracker plugin the owner turned on. Still not built: keeping a tracker in sync
both ways, issue edits that change tasks, and webhooks. They would let anyone who can write an issue steer the queue,
and would need a server and tokens the plugin does not keep.
