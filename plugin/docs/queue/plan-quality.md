# Work queue reference: plan quality

Should we build it, and will this plan hold? Those are two questions. The first is yours, and it belongs in the
[plan register](../plan-register.md#decide-before-you-build). This page is about the second: a technical look at a task
that is already ordered, before and while an agent works on it.

Part of the [work queue reference](../queue.md). Plan review, riskiest assumption first, start checks, decided for you, door and blast radius.

Say the task is "End the trial after 14 days". Two things can be wrong with it, and they go to different places:

| | An assumption the code can disprove | A choice only you can make |
|---|---|---|
| Example | "Every account has a start date we can count from" | "Does an account that was paused get its days back?" |
| Who settles it | The agent, by looking or by a small test | You |
| Where it goes | `risk_first` on the task ([below](#riskiest-assumption-first)) | An owner question in `waiting_on`, so the task does not start on a guess |
| If it goes wrong | The agent stops early, delivers PARTIAL and asks one question | Nothing is built until you answer |

## Plan quality before and during a track

### Plan review before a risky task

A wrong data model or file boundary is cheapest to find before a 40 to 120 minute track starts on it. Before `fill`
starts a risky task, the intake triage's step (see [orchestration.md](../orchestration.md#intake-triage)) also checks the
plan against the code with a fixed checklist, in one pass: data model and migrations, public interfaces and file
formats, irreversible steps, file boundaries (a file the change needs that the task does not own), and assumptions the
mission makes that the code contradicts. The agent is asked for `file:line` on every point. A point that names a file
without the line number still counts; one that names no file does not.

- **Risky:** the class is in `planReview.classes`, or the task meets an accepted sensitive zone
  ([catalog.md](../catalog.md#sensitive-zones); none by default). Ravenseat ships with `["D+"]`, high-risk database or
  security work. Another class, such as `D`, is reviewed only when your project adds it. Never a fix task or a
  continuation. Full mode only.
- **The answer:** `PLANREVIEW ok|notes|ask`, recorded with `ravenseat triage <id> --plan <ok|notes|ask> --plan-note "..." --plan-files "<the FILES line>"`
  (with or without `--verdict`). The FILES line (or `--plan-files`) decides whether the answer names a file; `FILES: -`
  means none.
- **`planReview.mode`:** `advisory` (the default), `block` (off by default because it stops work) or `off`. What
  happens to an answer:

| Answer | `advisory` | `block` |
|---|---|---|
| `ok` | The task starts | The same |
| `notes` that name a file | They go into the mission, and the task starts | The same |
| `notes` that name no file | Dropped. The review counts as `ok` | The same |
| `ask` that names a file | It goes into the mission as a note, and the task starts | It becomes the owner question `planreview-<id>`, and the task waits for you |
| `ask` that names no file | Sent back for clarification, at most twice. After that it becomes an owner question, and the task waits for you | The same |

You answer such a question with "Keep and start anyway" or "Rewrite".

`ravenseat info` and the board's detail panel show the result (**Plan review**). Friction: one short read-only agent run
per risky task, and no other wait.

### Riskiest assumption first

`risk_first` (optional, one sentence) names the assumption that would sink the plan and how to check it. The mission
then tells the track to check it first, in at most about 20 minutes, and to write `RISK held` or `RISK failed` in its
report; if it failed, the track stops and delivers PARTIAL with one owner question instead of building on a guess. A
task in an accepted sensitive zone without `risk_first` gets the default "prove the choice can be reversed before
building on it". Set it with `ravenseat add ... --risk-first "..."` or `ravenseat edit <id> --risk-first "..."` (`""`
removes it); it is locked after the start like `acceptance`. The block is always on. Without the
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
whose `content_min` is over 180 minutes gets one line suggesting it be split; `add` says it already over the upper target
for the class (K 120, D 50, D+ 30, U 75). `add` gives a task with several warnings one line (`ravenseat add --warnings
<id>` prints each in full), and `fill` does not repeat them unless the task has changed since. A D or D+ task with no `acceptance` and no
`done_when` gets one line, unless it says why it has none: `ravenseat add ... --no-criteria-reason "<why>"` or `ravenseat
edit <id> --no-criteria-reason "<why>"` stores `no_criteria_reason` on the task (`""` removes it). At
`receive`, an `ownerQuestions=<n>` on the RESULT line that does not match the items under the report's owner question
heading gives one NOTE. None of these ever stops a task, except the ownership statement in `"refuse"` mode at `add`;
only that one has a setting (`planChecks.ownershipProse`, where `"off"` silences it). Lite mode skips the three ownership checks and the size limit.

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
approved or merged because of them. Always on in both modes (two lines per report).
