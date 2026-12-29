---
id: P
title: project rules
always: true
---
- Smallest change that works; reuse first.
- New behaviour: a justified default, no setting; off if it stops work or costs tokens, unless the owner says so.
- Plain English, no em dashes; never edit README.md.
- Attack strings: only built at run time.
- Unit tests: pass dependencies in; no vi.spyOn, vi.mock, fake timers.
- Tests that spawn or load a page: an existing E2E file; new file: owner's yes; removed: lower the e2eFiles max.
- Test helpers: cleanEnvNoGit() for child env, seedQueue() not raw JSON, copyRepo not git init.
- Precheck: Number.isFinite right after Date.parse, windowsHide: true on spawns, parseJson for JSON, renameWithRetry over fs.renameSync.
- Comments, in code you touch: why, limits, traps, order, beside the code; no dates, history, repeats. Function: its promise, max 5 lines. File header: 10, no lists. Changed code: fix its comment too. Keep tool marks (error-ignored, node-safety-ok, eslint-disable, @shared, first JSDoc line).
