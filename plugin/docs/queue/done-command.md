# Work queue reference: the done command

"The trial banner is gone for paying customers" is what you want. Written on the task before it starts, it is an
acceptance criterion a reviewer can answer. A done command goes one step further: it is a command that has to pass before
the task counts as delivered.

Part of the [work queue reference](../queue.md). The done command, the fix-round cap and the locked finish line.

## Does the task need one?

No. `done_when` is optional, and most of the page below applies only to tasks that have it.

| | With a done command | Without one |
|---|---|---|
| On the task | `acceptance`: "Paying customers never see the trial banner"; `done_when`: `npm test -- src/banner.test.ts` | `acceptance`: "The help page explains the 14-day trial"; no `done_when` |
| At delivery | The command runs in the task's worktree, then the project's quick gates | The project's quick gates, when it has any |
| The criterion | `reviewer` answers it when it runs, else `reviewer-gap` (nobody on a class K task that skips review with `review.classK` off): MET, NOT MET or UNCLEAR | The same |
| Red | A fix round with the command and its last output lines. After 3 rounds (the default) the queue can stop and ask you | The same for a red quick gate |

Use one when a single command can show that this task is done. Ask Claude "Which command would prove this is finished?"
before the task starts: afterwards the finish line [is locked](#the-finish-line-is-locked-after-the-start). A green
command covers only what it tests, so read the criterion too.

## The done command and the fix-round cap

`done_when` is a command the owner or the orchestrator picks, so "done" means more than the track's own RESULT line.

- **The mission** states it (`**Done command (binding):**` in the track block): the track runs it from its worktree
  root before it reports DONE.
- **`ravenseat receive <id>`** runs it first, through the shell, in the worktree that has the track branch checked out
  (`--done-cwd <folder>` overrides; with none, a worktree detached at exactly the branch tip; with neither, receive
  stops and changes nothing). A PARTIAL delivery is
  not checked. Green: receive goes on as before and saves `done_check` (`ok`, `exit`, `tip`, `step`, `at`, and `zeroTests` when its output says no test ran).
  Red, or over the time budget: no review package for reviewers, the blocker `gate-red`, and a fix round
  (`ravenseat resume <id> --reason fix`, run by receive) whose brief carries the command and its last output lines. Exit 1.
- **`ravenseat merge <id>`** runs it again unless the last green run was on the same branch tip with the same command. Red
  is handled as in receive, and nothing is merged.
- **Only the tail is kept** (40 lines, each cut to 400 characters) in
  `<scratchpad>/done-<id>.md` and the fix brief; the full output is never stored, so a secret printed early in a
  long run is not copied around. The tail is redacted before it is cut (`lib/storeText.js`, the shared route for agent
  text on disk; a redaction that fails stores `[withheld: ...]`, never the raw text). Every module that stores agent
  text is listed in `lib/sinkRegister.js`, and a guard test fails when a new one is not. `doneCheck.timeoutSec` (default 600) is the time budget per run. On Windows a
  timeout stops cmd.exe; a process it started can live on until it ends by itself.

**The fix-round cap.** Every `ravenseat resume <id> --reason fix` counts (the task's `resumed` list; a `context`
continuation does not). At `max_fix_rounds` (the task) or `maxFixRounds` (the config, default 3) the queue stops
retrying by itself and asks the owner the usual way: it registers the owner question `<id>.fixcap<N>`, puts it in
the task's `waiting_on` and opens the blocker `owner-question`, prints `FIX-ROUND CAP` and exits 8 (`receive` and
`merge` pass the 8 on). When the reviewers' findings already show that the next round needs you, the same question is
registered as soon as the last chosen reviewer has reported, before `resume` (by the reviewer's stop hook, else by
`ravenseat review-item <id>`, which prints it in full), so you answer once. It is withdrawn when `review-item` closes
the findings it asks about, unless `review-item` has printed it or `resume` has asked it: then only your answer, or a fix of every finding it names, ends it. A
withdrawn id is never used again: the next question of that round is `<id>.fixcap<N>.2`. A blocker you opened yourself
(`ravenseat block`) before the question stays; one put over the question's own blocker stays too, until you unblock the task. `ravenseat resolve <id>.fixcap<N> --answer "…"` allows exactly one more round, and the answer is in
its brief; the next one asks again. A yes you already gave is enough: for a task in review with an open finding, a
file you grant (`edit <id> --add-files … --by owner`) or your answer to a question that names the finding also allows
exactly one more round, without this question and below `errorRoute.hardCap`. A granted file counts for code and CI
causes only: with an open architecture or security-design finding, your answer must name that finding. Code, CI and unknown causes go on past the cap by themselves, up to the hard limit (errorRoute.hardCap, default 8); an open security-design finding asks you the design choice itself: keep the guard (recommended) or change it, and for a finding about no guard file, make the change (recommended) or leave it. A MEDIUM the reviewer marked mechanical, without an [architecture] or [security-design] tag, counts as code. So does any finding of reviewer-tests without such a tag: it asks for a test. A LOW never asks you, not even with a tag: the agent fixes it, places it or says why not. For an architecture or security-design finding, your answer covers the findings its question names, in later rounds too: you are asked again only about a new finding, one whose class or text changed, or at the hard limit. A ready-made choice also covers the same gap reported again: the same class and file, and the same line or a report that names the earlier finding. Only an answer recorded as yours (`--by owner`) lasts that long. It must also be a ready-made choice (its number or its exact text) or nothing but a short plain yes: "yes", "ja", "as recommended" or "som anbefalt", also with question numbers or the task's or the question's id in front ("1-8 som anbefalt", "1 til 8 som anbefalt"). An answer with any other word ("yes, but only tonight") allows its own round, and you are asked again in the next one, unless the reviewer that raised the finding names it on a `FIXED:` line in its newest report: then your answer still counts (not when it is a limit or a refusal, nor when the chat line stored with it was not found in the chat, is unknown or has no words beyond a plain yes), also when that report has other findings. The finding stays open for the merge gate. When the finding names protected files the task does not own, a guard change question lists them, and "Change the guard as the finding says" adds exactly those; no other choice adds a file. An answer given through your chat line (`--owner-said`) lasts only when that line passes the same rule; with a `--reading`, the answer must be a ready-made choice and the reading must name it or say yes to the call. When a call as you quotes no line, but the push guard logged one for that question in the last 10 minutes, that line is stored with the answer and judged the same way; an answer on the board or in your own terminal has none. If that log is damaged, the answer is stored all the same and allows its own round only. The same holds for an answer stored by `ravenseat apply` with no quoted line, since no line is logged for that command. An answer that does not last covers nothing in later rounds, and the findings its question named are asked about again, also when an older answer covered them. Your older answers about other findings stay, unless the newer answer is a refusal ("no", "stop", "Take it over"), takes an answer back ("I take back my yes") or is a limit ("only this once", "until Friday"): that ends them all, in the same round too. Of a chat line that answers several questions ("1 ja, 2 nei"), only the part about this question counts here, when the `--reading` quotes that whole part for it (`<id>: 1 because '1 ja'`); otherwise the whole line does. Choosing "Take it over" or "Cancel the task", here or for a plateau question, stops the later rounds as well, until you answer that question again: `ravenseat resolve <id>.fixcap<N> --choice 1 --by owner`, or `ravenseat resolve <id>.plateau<N> --choice 1 --by owner` for the plateau question. A higher cap: `ravenseat edit <id> --json '{"max_fix_rounds": 5}'`; giving up:
`ravenseat set <id> cancelled`.

**The fix-round plateau** (off by default since 17.12: every recorded plateau was a false alarm, and the cap above
still bounds the rounds; `"fixPlateau": true` turns it on). When on, before a fix round the queue also asks the owner, the same way, when the previous fix round
committed nothing (the branch tip did not move) or the check fails exactly as before it (same kind, exit and output
tail; durations, clock times and shas do not count). The question is `<id>.plateau<N>` and the output says
`FIX-ROUND PLATEAU` (exit 8). The cap is checked first, and a round the owner allowed past the cap is not asked again.
Each fix round saves `tip` and `signature` in `resumed`, so the next one can compare, also while the check is off.

**The gate cannot run.** A red quick gate at `receive` whose own first program is not found (sh exit 127 "not found",
cmd.exe "is not recognized" or 9009, PowerShell "The term ... is not recognized", spawn ENOENT) is run once more on the
base (the main checkout, at most 30 s). When the program is missing there too, no agent can fix it: `receive` prints
`GATE CANNOT RUN`, registers the owner question `<id>.nogate<hash8>` (the first 8 hex of the gates setup hash), keeps
`gate_broken` on the task and exits 8. The same setup asks once; a changed `gates` setup forgets the verdict. A program
missing only inside a script (`npm run lint` without eslint), "Cannot find module" from the track's code, or a base that
runs the command gives the fix round as before. Answering the question allows a fix round. No setting
turns it off.

### The finish line is locked after the start

`done_when` and `acceptance` are fixed before a task starts and checked by someone else than the track, so a track
cannot move its own finish line ("implementation complete" is the track's claim, "verified complete" is the gap
reviewer's verdict against criteria the track could not change).

- **Before the start** (status `proposed` or `waiting`, no `started` time) anyone may change them, as any field.
- **After the start** (`running`, `picked`, `review`, `done`, `cancelled`, or a `started` time kept after a release)
  `ravenseat edit` and `ravenseat undo` refuse a change unless `--by owner` (or the board, which passes `--by theBoard`). Anyone
  else gets `done_when is locked after start; ask the owner (ravenseat question)`, and nothing is written.
- **The start is the agent's start**: a task `fill` marked `running` (or released with `set <id> waiting`) whose attempt
  never started (no start row of its agent in the time log, so no agent picked it up) is still editable, for example
  `edit <id> --files ...`. Status `review` or later, or a task with no attempt record at all (`pick`, `cloud`), stays
  locked as above. The prompt file `fill` wrote may still name the old values: `fill --ids <id>` writes it again.
- **From inside a track worktree** (the cwd is on a `<branchPrefix><id>` branch, `queue/<id>` by default) the change
  is refused whatever `--by` says, before or after the start: `--by` is only a name, and a track can type it too.
- **Adding files after the start:** `edit <id> --add-files a,b` also works from the track's worktree, and it is the first thing to try. Agreed work gets nearly every file at once: free files, the project's source, test and doc files, guards and hooks included, `.json` data files in the plugin's code folder, and pure test, lint and type configs (`vitest.config.*`, `eslint.config.*`, `tsconfig*.json`). A hotspot or another active task's file is refused. These still wait for `--by owner`: folders, secret and env files, `settings*.json`, `hooks.json`, the queue config, CI, migrations, `.claude/` and other tool setup, `CLAUDE.md`, package files and lockfiles, configs that hold more than checks (`pyproject.toml`, `Cargo.toml`, `setup.cfg`, `tox.ini`, `Makefile`, `Justfile`, `.pre-commit-config.yaml`), a `*.baseline.json` whose guard the task does not own, an auth or RLS file the mission does not name, and a guard, hook, data file or config the mission says not to change. A guard, hook, data file or check config granted this way is checked by reviewer-security instead of you. Every grant is logged ("files added during the track", `files-auto-granted`) and listed at receive.
- An edit that sets the same value again is not a change, and other fields in the same edit are not affected by the
  lock (an edit that touches a locked field stops as a whole).

The lock is a guard against a track editing its own criteria, not an access control: a session in the main tree can
still pass `--by owner`, and the changelog (`ravenseat undo --show`) records who did.
