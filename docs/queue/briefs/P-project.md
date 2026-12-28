---
id: P
title: how this project does it
always: true
---
- Smallest change that does the job; reuse before you add.
- A new behaviour gets a justified fixed default, not a setting; anything that stops work or costs tokens stays off unless the owner said otherwise.
- English, plain words, no em dashes; never edit README.md.
- No attack strings in files; build them at run time.
- Unit tests: pass the dependency in, never vi.spyOn, vi.mock or fake timers.
- A test that spawns or loads a page: an existing E2E file, never a unit file.
- e2eFiles baseline: a new E2E file needs the owner's yes; remove one: lower max in that commit.
- Env for a child in a test: cleanEnvNoGit() (helpers/runNode.ts).
- A test queue: seedQueue() (helpers/), never raw JSON.
- A test git repo: copyRepo (fixtures/gitTemplate.ts), never git init.
- Precheck wants: Number.isFinite right after Date.parse (NaN), windowsHide: true on spawns, parseJson for JSON and renameWithRetry for a move (lib/stateFile.js), never fs.renameSync.
