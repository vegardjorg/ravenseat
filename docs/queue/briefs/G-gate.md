---
id: G
title: a new check (gate)
applies: {"label": ["gate"]}
---
1. Red first, recorded: the check fails on the original bug or a kept fixture, then passes on the fix (the protocol's Gate tasks section).
2. Near misses: two ordinary inputs close to the bug that must pass, as rows in the same test. No other tests for the check.
3. Keep the check and its fixture in owned files; the orchestrator registers it at merge from your report, never you.
4. The failure message names the file:line and the way out, so the next track can act on it alone.
5. Say in one line in the report what the check does NOT catch.
