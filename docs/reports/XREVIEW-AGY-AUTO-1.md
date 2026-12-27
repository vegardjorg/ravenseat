# XREVIEW-AGY-AUTO-1: the automatic adversarial review with a real Antigravity

Tried on 27.12.2026 on Windows 11 with the signed-in `agy`. Answer: yes, it works from the count of commits to a proposed
task, both when Antigravity leads and when Claude Code leads with Antigravity as the reviewer. Before this task the first
case stopped at an unchecked list.

## What was tried

Two throwaway projects in `C:/prosjekter/tester/rs-agy-xreview-1227`, each with its own queue data and a copy of this
branch's plugin. Neither Claude Code nor Codex was on the PATH, and no Codex was started.

- Settings in both: `adversarialReview.enabled` true, `everyCommits` 2, `agents` `["antigravity"]` (named, not left to the
  default). `confirmed` was left on its default.
- The code: a small made-up shop. After the first pulse two commits came. The second had the planted fault: a discount "in
  percent" that subtracts the number itself (`return sum - percent`), against its own comment.
- The leader was set by hand with `RAVENSEAT_HOST` in both.

## Round 1: Antigravity leads, Antigravity reviews

A real `agy -p` session with full access led the queue. It was told to run `ravenseat pulse-check` and the commands that
come in `XREVIEW RUN` lines.

**Same provider.** Reviewer, checker and leader were all Antigravity. Claude reviews only in a queue it leads, so Codex was the
only other provider possible here, and it was not to be started.

Did the review start by itself at the count? **Yes.** The first pulse after the two commits made the review and printed
the command. On this host the session must run that command; Ravenseat can leave nothing running.

```
$ ravenseat pulse-check          (before the commits)
SILENT

> ravenseat pulse-check          (the agy session, after two commits)
ACTION: 1
XREVIEW RUN AR-1 antigravity: nothing runs it yet, since this host ends a run when the command that started it ends. Next, as a background command: ravenseat xreview run AR-1 antigravity

> ravenseat xreview run AR-1 antigravity          (1 min 26 s)
AR-1 antigravity: answered
Next: ravenseat pulse-check (it gives the joint list when every agent is done).

> ravenseat pulse-check
ACTION: 1
XREVIEW RUN AR-1 check: nothing checks its findings yet. Next, as a background command: ravenseat xreview run AR-1 check

> ravenseat xreview run AR-1 check          (1 min 14 s)
REVIEWER DONE AR-1 findings: it answered.
Next: ravenseat pulse-check (it reads the answer and gives the checked list).

> ravenseat pulse-check
ACTION: 1
XREVIEW IN AR-1: 2 finding(s) (H 1, M 1, L 0) from antigravity, checked by antigravity: 1 confirmed, 1 exaggerated, 0 false, 0 known. Next: give the owner the numbered list in ...\AR-1-owner.md, in full. "As recommended" takes it all: ravenseat decide --apply-recommended --ids "ADV-F-1" --by owner --owner-said "<the owner's line>".

$ ravenseat fill --ids ADV-F-1
ADV-F-1 (proposed) cannot be started now (see next and show --full; start --force only on the owner's word). Nothing was started.
```

## Round 2: Claude Code leads, Antigravity reviews

The pulses were run by hand; there was no Claude Code session. The check of the findings was sent to Antigravity with
`clientRoutes.findings`, because nobody was there to start a Claude agent.

Did the review start by itself at the count? **Yes.** The pulse after the two commits started `agy` in the background. That
pulse prints nothing about it, so the status is the evidence:

```
$ ravenseat pulse-check          (21:31:57, before the commits)
SILENT
$ ravenseat pulse-check          (21:32:49, after two commits)
SILENT
$ ravenseat xreview status       (21:32:57)
Automatic adversarial review: on, 2 of 2 commits since 8dd5aa6c4b9d on main. Agents: antigravity.
Running: AR-1 since 2026-12-27T21:32:46.447Z, 8dd5aa6c4b9d..3f5ce4f5793f. antigravity: waiting
$ ravenseat xreview status       (21:34:58)
Last: AR-1 at 2026-12-27T21:34:51.201Z, 2 finding(s) (H 1, M 1, L 0). The list: ...\AR-1-list.md
The findings of AR-1 are being checked against the code since 2026-12-27T21:34:51.515Z by antigravity; the list comes when that is done.
$ ravenseat pulse-check          (21:36:45)
ACTION: 1
XREVIEW IN AR-1: 2 finding(s) (H 1, M 1, L 0) from antigravity, checked by antigravity: 1 confirmed, 1 exaggerated, 0 false, 0 known. Next: give the owner the numbered list in ...\AR-1-owner.md, in full. ...
$ ravenseat fill --ids ADV-F-1
ADV-F-1 (proposed) cannot be started now (see next and show --full; start --force only on the owner's word). Nothing was started.
```

## What it showed

- The planted fault was found in both rounds, confirmed as HIGH at `src/discount.js:6`, and became the proposal ADV-F-1. In
  both rounds one more finding (percent is not validated) was called exaggerated and made no task.
- No agent changed a file in either project (`git status` was clean), though agy had full access.
- In both rounds the check ran with the usual model of `agy`, the same as the review: no other model was asked for. So
  the check was a second look, not a second opinion.

## What was not tried

- A reviewer from another provider than the leader's when Antigravity leads.
- An `XREVIEW CHECK` line run by a real Claude Code session: round 2 used the route instead.
- An Antigravity session that leads after a plain `ravenseat takeover`, or in its window. The leader was set by hand and the
  session was told which lines to act on.
- Live: a check command that is never run, an empty answer and an answer in another form. Unit tests cover them.
- `ravenseat orchestrator programs` in a full-access agy session. The request came after the session had started, and no
  further run was needed, so none was made for it.
