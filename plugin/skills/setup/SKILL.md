---
name: setup
description: 'Set up the current project for the work queue (Ravenseat plugin): queue.config.json, docs, CLAUDE.queue.md, .gitignore, recommended settings, the empty queue, a smoke test, and optionally the user''s own TODOs and plans as queue entries. Use when the user types "/ravenseat:setup", "set up the queue", "install the queue in this project", or when a queue command says there is no queue.config.json.'
disable-model-invocation: true
---

# /ravenseat:setup: set up this project for the work queue

Set up the CURRENT project; ASK where a step says so; never push. Extra instructions: **$ARGUMENTS** (empty = none).

**First Read `${CLAUDE_PLUGIN_ROOT}/skills/setup/reference.md`**: every step in full (its `<plugin root>` is
`${CLAUDE_PLUGIN_ROOT}`). Per-step detail: `${CLAUDE_PLUGIN_ROOT}/docs/queue/skill-setup-details.md`, same headings.

Fast path: steps 0 to 3 with ONE question; the rest on safe defaults.
0. Check: node 20+, `ravenseat setup --dry`; already set up: say so and stop.
1. One question: Recommended, Local or Full mode; no answer: write nothing.
2. Write: `ravenseat setup --claude-md --settings`, then `ravenseat doctor`.
3. Queue: init, demo task, smoke test; commit with a pathspec; tell the user to start a new session, and how to start.
Later, one question each: safety basics, parallel tracks and spending (or a preset), what the project has, what is off (the backup first, as recommended).
Then the offers in ravenseat settings advise --json (offers, not the differences) as /ravenseat:tune step 2b asks them: each once, accept-only, Skip is the default, never a popup.
4. Bring in the user's own work: ASK first, add only the yeses.
