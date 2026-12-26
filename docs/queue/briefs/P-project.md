---
id: P
title: how this project does it
always: true
---
- Smallest change that does the job; reuse an existing file or function before you add one.
- A new behaviour gets a justified fixed default, not a new setting; anything that stops work or costs tokens stays off unless the owner said otherwise.
- Changelog: one short line in changelog.d/<ID>.md (Added, Changed, Fixed or Hardened), user effect first.
- README.md: never edit it in a track.
- Writing: English, plain words, no em dashes.
- No attack strings in files; build them at run time in the test.
- Unit tests in tests/orchestrator/lib/__tests__: pass the dependency in (fsImpl, a callback), never vi.spyOn, vi.mock or fake timers.
- Precheck wants: Number.isFinite right after Date.parse, parseJson (lib/stateFile.js) for JSON files, windowsHide: true on spawns.
- Move a file in plugin/scripts with lib/stateFile.js renameWithRetry, never fs.renameSync.
- A test that needs a git repo: copyRepo from tests/orchestrator/__tests__/fixtures/gitTemplate.ts, never git init.
