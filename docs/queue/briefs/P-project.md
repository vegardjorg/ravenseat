---
id: P
title: how this project does it
always: true
---
- Smallest change that does the job; reuse before you add.
- A new behaviour gets a justified fixed default, not a new setting; anything that stops work or costs tokens stays off unless the owner said otherwise.
- Changelog: one short line in changelog.d/<ID>.md (Added, Changed, Fixed or Hardened), user effect first.
- README.md: never edit it in a track.
- Writing: English, plain words, no em dashes.
- No attack strings in files; build them at run time in the test.
- Unit tests (tests/orchestrator/lib/__tests__): pass the dependency in, never vi.spyOn, vi.mock or fake timers.
- Precheck wants: Number.isFinite right after Date.parse, parseJson (lib/stateFile.js) for JSON files, windowsHide: true on spawns.
- Move a file in plugin/scripts with lib/stateFile.js renameWithRetry, never fs.renameSync.
- A test git repo: copyRepo (tests/orchestrator/__tests__/fixtures/gitTemplate.ts), never git init.
