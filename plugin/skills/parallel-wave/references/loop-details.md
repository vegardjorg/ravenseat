# The loop: details per step

Part of the `parallel-wave` skill. The core states each step in one or two lines; read the step here when it comes up
(a TRIAGE block, a batch group, a `wait` exit, low parallelism, a stop).

1. **Fill the slots**, ONE call: `ravenseat fill --scratchpad <scratch>` (next → start → track file → shared part →
   mission prompt; exit 4/5/6 = budget/night pause/wind-down). It ends with "Start these in the SAME turn:" and one
   line per agent with `subagent_type` and the finished agent message (also in `<scratch>/queue-fill.json`). Start ALL
   of them in the same turn with exactly that message. At loop start and each round without start/set:
   `ravenseat orchestrator pulse --session "<session>"`.
   - **On a repeated pulse tick** (a scheduled or looped prompt) run ONLY
     `ravenseat pulse-check --agent --session "<session>" --scratchpad <scratch>` (`--agent`: ACTION exits 0, so the
     call is no failed call; the status is the first line): on `SILENT` stop, no status text, and never show that word
     to the owner; on
     `ACTION: <n>` do the listed items, each with the command on its line. An `Unchanged: N conflicts, M inspections`
     line means lines shown in full before are still open (not handled); `--full` shows them again.
   - **The owner first:** a message from the owner is answered before the next queue step, and a queue the owner
     stopped stays stopped. Otherwise little status text: one plain line after each merge or fix, nothing after a
     background notification that changes nothing for the owner. Keep turns short; a hand-back does not start a
     full round before the owner's message is answered (REVIEW-PILE 11.12).
   - **Batch queue:** it packs itself: the pulse and `fill` pack a group at its lower target, or one whose oldest task
     has waited over 24 hours (`AUTO PACK` lines). To pack earlier, or with `autonomy.transitions` off, run
     `ravenseat batch pack --auto` (proposal) and `--auto --execute`.
   - **Intake triage:** when `fill` prints `TRIAGE <n> task(s) first`, the block also has a `triage` agent per task
     (read-only, cheap); start it like the others. It answers `TRIAGE ready|done|stale|adjust`; record that with
     `ravenseat triage <id> --verdict <v> --note "<its note>"`. ready and adjust start on the next fill; done and stale
     become the owner question `triage-<id>` with choices, asked at the end of the round. Never close or cancel such
     a task yourself. A stale task the queue made itself (added by ci watch or the inspection agent) can close at once:
     open the lines and commits its note cites BEFORE you record stale, since the command only checks that they exist.
     When it prints `CLOSED AS STALE`, list that closing in the round text.
2. **When a track delivers:** `ravenseat receive <id>` BEFORE merging (status review, the review package as plain files
   in `<scratch>/rev-<id>/`, the track's RESULT line from the transcript, one reviewer prompt per reviewer for the
   class, and the merge command). Read the long report only when RESULT says PARTIAL, RED or ownerQuestions>0. Start
   the reviewers `receive` prints (fixed per class plus the helper agents that hit) in the SAME turn. Fix round on
   findings with `ravenseat resume <id> --reason fix --from <reviewer,...>` (CONTINUE: SendMessage the line it prints;
   else a new agent) naming the reviewer types whose findings caused it (the reviewer hit rate). When review is green:
   **`ravenseat merge <id>`** from Bash in the foreground (merge with `--wave-base`, optional migration push if
   configured, `gates --quick`, `set <id> done` with cost and findings, `fill`). It stops at the first error with the
   step and an excerpt; full log in `<scratch>/merge-<id>.log`. PARTIAL = continuation in a new agent, not a merge.
3. **New work** from reviewers, planners or tracks goes in with `ravenseat add` (agents' tasks get status `proposed`
   and start only after `ravenseat approve <id…>`). Investigations and ideas that are not concrete tasks become plan
   entries (`ravenseat plan new`, priority `owner`, maturity `idea`). A post-merge defect, a red base or an owner-found
   bug also gets a gate proposal when its class is repeatable (`gate-from-incident.md`).
4. **Answers from the board:** `ravenseat resolutions --unlogged`; log them where the project keeps decisions, then
   `ravenseat resolutions --mark-logged <id…>`.
5. **Low parallelism:** when fewer agents run than `parallelThreshold` of `maxConcurrent`, `fill`/`receive`/`pulse`
   print a short diagnosis. "simple" findings come with a ready command; "complex" ones go to the owner with a
   recommendation.
6. **Reprioritise** after every 5 finished tasks and when the owner answers: split tasks that are too large, adjust
   value.
7. **Wait on the owner:** when a round ends, something waits on the owner (owner questions, proposed tasks, QA) and no
   agent is running, start `ravenseat wait` with `run_in_background: true` (a no-op when one already runs).
   - `OWNER ACTED: ...`: the owner answered on the board: run a normal round, starting with
     `ravenseat resolutions --unlogged`. `answer <id>` in that line means the round is ready and needs its agent:
     `ravenseat resume <id> --reason context`, then start the agent line.
   - `TRACKS NEED A LOOK: ...` (exit 0): a track never started or has gone silent: `ravenseat show` says what to do
     for each; do it, then start `ravenseat wait` again (each finding wakes it once).
   - `TIMEOUT, nothing changed` (exit 0, after 8 h; not a failure): start it once more, then stop.
   - A chat answer does not wake it. It only works while this session is open (also via Remote Control) and costs no
     tokens while it waits.
8. **Stop** when `ravenseat state` gives exit 3 or the day budget is used: present the owner questions that unlock the
   rest (sorted by how many tasks each unlocks). `ravenseat orchestrator stop` when the loop stops.
