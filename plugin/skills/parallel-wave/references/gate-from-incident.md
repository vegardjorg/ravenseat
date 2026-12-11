# Gate from incident

Part of the `parallel-wave` skill. Read it on a post-merge defect, a red base or a bug the owner reports.

A failure that got past the gates once can get past them again, so a repeatable failure becomes a check.
- **When:** a post-merge defect (a reviewer, a later track or a user finds a bug in merged code), a red base (the
  `<id>-BASE<n>` or `BASE-<sha7>` fix task after `ravenseat merge` exits 9), or a bug the owner reports.
- **Only when repeatable:** propose a gate only when the failure class can happen again (another track could make
  the same mistake: a missing error check, a renamed symbol with callers left, an unescaped value). A one-off (a
  typo, a single wrong value) gets the fix and nothing more. An open gate task for the same class is extended with the
  new place, never duplicated.
- **The proposal:** `ravenseat gate "<failure class>" --from <id> --where <file:line>` makes it, or `ravenseat add` with
  `"labels": ["gate"]` and the title `Gate: <failure class>`, as a proposed task (the owner approves it; list it with
  the round's owner items). The mission names the failure class and the incident (merge commit, task id or the
  owner's report, with file:line), and carries the gate criteria from `/ravenseat:review` ("The gate criteria" in its
  SKILL.md) word for word: clear purpose, reproducible failing example, low maintenance cost, red first, in the
  project's own gates.
- **Red first:** `acceptance` includes `The new check fails on the original bug or a minimal reproduction, and passes
  on the fixed code (both runs shown in the report).`, and `done_when` is the command that runs the new check when the
  project has one. When the fix is a separate task it `depends_on` the gate task, so the check is shown red on the
  real bug first; when the fix has already merged, the red run is on the commit before the fix or on a reproduction
  kept as a fixture. On delivery, read the "Red first" section of `track-result.md`: a gate task without both runs
  gets a fix round.
