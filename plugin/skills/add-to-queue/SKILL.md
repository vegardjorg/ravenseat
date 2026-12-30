---
name: add-to-queue
description: Add saved-up or new work to the work queue (`ravenseat`) as right-sized tracks (K 90-120 min, D about 40, D+ 25-30, U about 60; small tasks in the batch queue) with class, project, feature, ownership, dependencies and owner questions; also a plan entry (`/add-to-queue PL-…`). Use on "add to the queue", "/add-to-queue …", or a wish to send work to the continuous queue. Builds nothing itself.
---

# Add to the work queue

What goes in: **$ARGUMENTS** (if empty, ask what to add, or use the tasks the user described).
You only ADD work: never build, start agents or run `ravenseat start`/`set`. One exception: a typo-size change the user
asked for is fixed in the session, no question, no task (reference "Fix it now").

**First Read `${CLAUDE_PLUGIN_ROOT}/skills/add-to-queue/reference.md`**: every step in full (its `<plugin root>` is
`${CLAUDE_PLUGIN_ROOT}`). Step detail: `${CLAUDE_PLUGIN_ROOT}/docs/queue/skill-add-details.md`.
Background: `${CLAUDE_PLUGIN_ROOT}/skills/parallel-wave/SKILL.md`.

Lite mode (`ravenseat mode`): one `ravenseat add` per thing, then step 7. Full:
0. Plan entry as input (`ravenseat plan get <id> --json`); 0b. shape a large request first.
1. Split by class (K, D, D+, U sizes); 2. one self-contained mission per track. For a fault, it says whether the cause is
   measured or assumed. Assumed: the first step is to reproduce or measure it, and when nothing is found the track stops
   and reports done (no question to the owner).
3. Map ownership with Grep/Glob; 4. project and feature (required); 5. one JSON file.
5b. 1-3 acceptance criteria; 6. ONE `ravenseat add --file`, then `ravenseat show`.
7. Report briefly; 8. investigations become plan entries.
