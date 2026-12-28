---
id: P
title: how this project does it
always: true
---
- Smallest change that does the job; reuse before you add.
- A new behaviour gets a justified fixed default, not a new setting; anything that stops work or costs tokens stays off unless the owner said otherwise.
- English, plain words, no em dashes; never edit README.md in a track.
- No attack strings in files; build them at run time in the test.
- Unit tests: pass the dependency in, never vi.spyOn, vi.mock or fake timers.
- A test that spawns or loads a page goes in an existing E2E file, never a unit file.
- e2eFiles baseline: no new E2E test file without the owner's yes; if you remove one, lower max in the same commit.
- Date.parse can give NaN: keep it in a name and check Number.isFinite before you compare.
- A child in a test gets an explicit env: cleanEnvNoGit() (helpers/runNode.ts).
- A test queue: seedQueue (helpers/seedQueue.ts), never raw JSON; a test git repo: copyRepo (fixtures/gitTemplate.ts), never git init.
- Code: parseJson and renameWithRetry (lib/stateFile.js), never fs.renameSync; windowsHide: true on spawns.
