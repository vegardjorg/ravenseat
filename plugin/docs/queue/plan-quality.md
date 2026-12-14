# Work queue reference: plan quality

Part of the [work queue reference](../queue.md). Plan review, riskiest assumption first, start checks, decided for you, door and blast radius.

## Plan quality before and during a track

### Plan review before a risky task

A wrong data model or file boundary is cheapest to find before a 40 to 120 minute track starts on it. Before `fill`
starts a risky task, the intake triage's step (see [orchestration.md](../orchestration.md#intake-triage)) also checks the
plan against the code with a fixed checklist, in one pass: data model and migrations, public interfaces and file
formats, irreversible steps, file boundaries (a file the change needs that the task does not own), and assumptions the
mission makes that the code contradicts. Only notes with `file:line` count.

- **Risky:** the class is in `planReview.classes` (default `["D+"]`), or the task meets an accepted sensitive zone
  ([catalog.md](../catalog.md#sensitive-zones); none by default). Never a fix task or a continuation.
- **The answer:** `PLANREVIEW ok|notes|ask`, recorded with `ravenseat triage <id> --plan <ok|notes|ask> --plan-note "..." --plan-files "<the FILES line>"`. The FILES line (or --plan-files) decides whether the answer names a file; `FILES: -` means none. An ask without a file comes back for clarification twice, then it becomes an owner question.
  (with or without `--verdict`). `notes` go into the mission as an addition; the task then starts.
- **`planReview.mode`:** `advisory` (the default; an `ask` is a note too), `block` (an `ask` becomes the owner question
  `planreview-<id>` before the start; off by default because it stops work) or `off`.
- `ravenseat info` and the board's detail panel show the result (**Plan review**). Friction: one short read-only agent run
  per risky task, and no other wait.

### Riskiest assumption first

`risk_first` (optional, one sentence) names the assumption that would sink the plan and how to check it. The mission
then tells the track to check it first, in at most about 20 minutes, and to write `RISK held` or `RISK failed` in its
report; if it failed, the track stops and delivers PARTIAL with one owner question instead of building on a guess. A
task in an accepted sensitive zone without `risk_first` gets the default "prove the choice can be reversed before
building on it". Set it with `ravenseat add ... --risk-first "..."` or `ravenseat edit <id> --risk-first "..."` (`""`
removes it); it is locked after the start like `acceptance`. Setting `mission.riskFirst` (on by default) to false turns the block off. Without the
field (and outside a zone) the mission is unchanged.

### Checks before a task starts

`add` and again `start` / `fill` print one WARNING line per task when something is cheap to fix now and expensive
after a track: a repo path the mission names that the task does not own, share or read (at most three named, plus "and
N more"; only real paths with an extension or in the tree, never links or prose; a short path the task owns by suffix,
such as `lib/x.js` for `plugin/scripts/lib/x.js`, a gitignored path, a "Source" paragraph and an inline "Do NOT touch"
or "Read also" sentence are left out), the mission's own ownership statement (`Owned files:`, `Owns:` or `Ownership:`,
as a line or a heading) when it names a path the task's fields do not cover or words that are no path, such as "their
tests" (`planChecks.ownershipProse`: `"warn"`, or `"refuse"`, where `add` stops with the same line; name the exact
paths in `owned_files` and keep ownership out of the prose), a K, D or D+ task with no
`owned_files`, and a D or D+ task without `content_min`. Such a task is stored with `content_min: null`: the estimate
still counts 30 minutes for planning, and `show`, `info`, `start`, `fill` and the board say "size not set". A task
whose `content_min` is over `planChecks.maxTaskMin` (180 minutes) gets one line suggesting it be split. A D or D+ task (`planChecks.criteriaClasses`) with no `acceptance` and no
`done_when` gets one line, unless it says why it has none: `ravenseat add ... --no-criteria-reason "<why>"` or `ravenseat
edit <id> --no-criteria-reason "<why>"` stores `no_criteria_reason` on the task (`""` removes it). At
`receive`, an `ownerQuestions=<n>` on the RESULT line that does not match the items under the report's owner question
heading gives one NOTE. None of these ever stops a task, except the ownership statement in `"refuse"` mode at `add`;
each has its own `planChecks.*` setting (all on). Lite mode skips the three ownership checks and the size limit.

### Decided for you

Agents are told to ask before a choice that is hard to undo. At `receive`, Ravenseat reads the delivery's diff for the
ones it can see (no tokens, never a stop): a new package, a migration or schema file, several deleted files, and a big
change with no Assumptions. Each is marked **not asked** when no owner question in the report names it, and one
`SIGNALS:` line says so. The existing stops (the merge guard on dependency files and migrations) stay as they are.

**Decided for you**, next to **Decided today** in Decisions and under `ravenseat decide --today`, lists these and the
proposals your rules approved (`ravenseat proposals`), each with what, the category, who decided ("Approved by your
rules" or "The agent decided"), when, and the cheapest way to undo it from where the task is now: `ravenseat proposals
undo <id>` before the start, a cancel after it, a fix round before the merge, a revert after it. It is never counted as
waiting on you. Settings: `decisionSignals.*`.

### Door and blast radius

Every track report has two lines: `Door: one-way` or `Door: two-way` (one-way: hard to undo once merged or used) and
`Blast radius: <one word>` (what breaks if it is wrong). `receive` reads them from the report (else the answer), prints
one `DOOR:` line, puts them in the review package and stores them on the task (`merge_danger`); a missing or malformed
line is **not stated**, never a refusal. The main reviewer writes its own two lines, and merge records them. A Check or
review card in Decisions, `ravenseat decide`, Decided for you and the `ravenseat pr` body show them; a one-way door gets
the badge **One-way door: hard to undo** and comes first within its group (in `decide`, among the items of its kind), and a reviewer who disagrees is shown next to
the track's call, not resolved. The agents write these lines, so they are **never a guard**: nothing is blocked,
approved or merged because of them. On by default in both modes (two lines per report); `mergeDanger.show` false
turns it off everywhere: the agents are told to leave the lines out, and receive, the cards, `decide` and the PR body
show nothing.
