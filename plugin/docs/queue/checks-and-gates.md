# Work queue reference: checks and gates

A green check says that one command passed on one commit. Before you rely on it, ask which commit it was, what was left
out and what is still open. This page shows where each answer stands, and what happens when a check is missing, flaky
or empty.

Part of the [work queue reference](../queue.md). What green means, no checks yet, the Checks tab, kickstart, known bugs as gates, red on base, repeats, hand reviews, flaky and empty gates, scope notes.

## What green means

A **gate** is a command your project uses to check a change, such as lint or a test run. `gates.quick` is for
each finished delivery. `gates.full` is the longer list, for the proof before a push.

Take a small bug: paying customers still see the trial banner. The agent says it is fixed. Ask Claude "What was checked
on this one, and what was not?", or look it up:

| You want to know | Where it stands |
|---|---|
| Which commit was checked | `ravenseat info <id> --field gate_check`: `tip` is the commit, `ok` the result and `at` the time. `ravenseat receive` ran the gate itself; the agent's own word is only information |
| Whether the gate ran at receive | `ran` in the same field. `ran: false` with `state: "deferred"` means it was put off to a later gate, only when you have set `receiveChecks.wideProbe` |
| Whether the whole suite ran | The commands in `gates.quick`. A targeted one (vitest with `--changed`) runs only the tests related to the change; `gates.full` keeps the whole suite |
| Whether the new test catches the bug | [Red on base](#red-on-base), once `gates.redOnBase` is set: the test must fail without the fix |
| Whether any test ran at all | A "no tests ran" note: [Green, but no tests ran](#green-but-no-tests-ran) |
| Whether it was green at the first try | A `FLAKY` line: [Flaky gate commands](#flaky-gate-commands) |
| Whether an earlier green run was reused | Not every receive or merge starts a new run: [when an earlier run is reused](../orchestration.md#when-an-earlier-run-is-reused) |
| Whether CI ran it | The run on GitHub for that commit. A CI file in the repo shows only that CI is set up ([the full gate in CI](#the-full-gate-in-ci)) |

At `ravenseat merge` the task gets a verification status, shown in the output, on the card and in the detail panel:

| Status | Means | On the card |
|---|---|---|
| verified | Your gates or done command passed. The code can still be wrong | no badge |
| audited | An agent reviewed the change, but no check ran | **Audited** |
| unverified | No gates, no done command and no agent review ran | **Merged, not verified** |

Tasks merged before this came have no status and no badge.

**A check stopped by its time limit is a case of its own.** With no failed test and no red command before the stop, it
proves nothing either way, and the merge can go on. The merge output then says `UNVERIFIED`, but the card shows no
badge, since its status is set from the gates the project has. The next full run or CI decides
([the rule](limits-and-safety.md#long-calls-the-wait-mode)).

**What stops, and what only warns.** A red quick gate or done command stops the merge and gives a fix round. Red on
base, an empty test run, a commented-out test and the scope notes are warnings for you and the reviewer. Red on base
can stop a merge only when you turn on `gates.redOnBaseStrict`.

## When a project has no checks

A project with no gates or no CI config still runs. You are told, and you decide:

- **Before a push:** with no gates the push guard asks, with how many commits go out. It never blocks. In Codex and
  Antigravity your "push" in the chat is the answer: the push goes on with one line about it. No CI config is
  not asked about: setup, doctor and `ravenseat push-check` say it. CI is detected by its config file (GitHub, GitLab,
  Bitbucket, Azure, CircleCI, Jenkins), which does not prove that it runs on this push. `ravenseat controls dismiss`
  stops the question for this project and leaves one quiet line in push-check and doctor. It remembers what was missing:
  if something else goes missing, push-check says so, and a push asks when that is the gates. `ravenseat controls restore`
  undoes it, and `ravenseat controls` shows where it stands. The dismissal is yours (queue.json in the data folder, not
  in git). `push.controlsWarning: false` turns the question and push-check's line off for everyone.
- **At `ravenseat receive`:** with no quick gates and no done command it says `NO CHECKS RAN`. On a K task it also prepares the
  light review (`reviewer-light`) until real tests have run: it stays on unless a CI config exists, gates.quick has a
  command that checks something (not only no-ops such as `true` or `echo`, judged with the package.json at the
  delivered tip; gates.full alone does not count), and this delivery's quick gate ran green with a positive test count
  (`tests_seen`, read from vitest, jest, mocha, pytest, unittest, cargo, rspec, go, `node --test` or AVA output; a no-op
  command's output never counts). A lint-only gate, an unrecognised runner, 0 tests or a red gate keep it on, and so
  does a delivery that changed what the quick gate runs: package.json `scripts` (any key; formatting does not count) or
  a file a quick gate command names, compared from the fork point to the tip (an unreadable package.json counts as
  changed). The count is read from patterns such as `N passed` anywhere in the output tail, so a non-test line like
  `links: 40 passed` from another tool also counts as tests (a known limit). One line says why it was added or skipped. `ravenseat helpers off reviewer-light` turns the review off, the warning stays.
- **At `ravenseat merge`:** the task is marked audited or unverified ([What green means](#what-green-means)).

`/ravenseat:setup` sets up gates and offers a CI template, and the [Checks tab](../checks.md) shows what the project has and what to add.

### The full gate in CI

On a GitHub project `ravenseat setup --ci` writes two workflows, never over a file that is already there:
`ravenseat-gates.yml` (`gates.quick` on the base branch and pull requests) and `ravenseat-full.yml` (every command in
`gates.full`, on a push to a `batch/` branch only). The second one is for the CI proof: a green run on exactly the commit you
push can stand in for the full gate on your machine.

1. Run `ravenseat setup --ci`, fill in the runtime lines in both files and commit them.
2. Turn on `push.ciProof` (it needs your confirmation; setup never turns it on). Setup puts `ravenseat-full` in
   `push.ciProofWorkflows` when that list is empty. It leaves a list with names in it, and an empty one while
   `push.ciProof` is already on, and says what to add.
3. Say "push": the tip goes to `batch/<day>-<n>`, CI runs, then the base branch is pushed.

An empty or unreadable `gates.full` fails the job, so it can never be a false proof. With `gh` missing, or CI pending,
cancelled or red, there is no proof and the local full gate works as before (see [limits and safety](limits-and-safety.md)).
With a remote that is not on github.com, or none yet, setup writes nothing for the proof and says so.

### The Checks tab and `ravenseat checks`

The board's Checks tab and `ravenseat checks` show, as cards, what the project has for checking its code (CI files, and
each kind of check with where it runs) and prioritized suggestions for what to add. It only reads the project's files and
runs nothing, so it shows what is set up, not that it works. A suggestion's button adds an investigation that ends in a
plan, never code (`ravenseat checks plan <key>`), or does a step that needs no agent: turn on an opt-in check
(`checks turn-on <key>`), turn on the stack packs (`checks packs --apply`), use the checks found as gates, or copy a
text to give Claude. Nothing changes your gates or guards without you. "Set aside" keeps a card away until you bring it
back, and a small red dot on the tab shows while a high suggestion is open. The tab also shows the guard registry and
the failures that went red the same way more than once.

The last security audit (`/ravenseat:review audit`) is on the tab too. Its row under Suggestions starts with Complete or
Partial and the number of open findings, then how many units are done and what the run cost, or "Cost not measured": the
figure is never an estimate. In place has the units by state, the open findings (confirmed, or to be validated) and what
changed since the run before. A finding counts as fixed only when the new run read its file again; otherwise it is listed as
not checked again, also when the file is gone or moved (the row says so). A run that looked at only some folders, left files out with `--exclude` (the globs are listed), or has
units left, always says Partial. The board only reads the run files. When one of them cannot be read, the tab names it:
repair the file, or move the folder of that run away and start a new run. A file that is only locked is read again.

Everything about it is on its own page, [The Checks tab](../checks.md): how to read it, exactly when the red dot lights,
[every card](../checks.md#every-card) with when it shows and what makes it important, the
[three thresholds for repeats](../checks.md#three-thresholds-for-repeats), the
[guard registry and repeated failures](../checks.md#the-guard-registry-and-repeated-failures), lite mode, turning it off,
[your own cards](../checks.md#your-own-cards) and [the commands](../checks.md#commands).

### Kickstart

`ravenseat kickstart` (or `/ravenseat:kickstart`, which explains it in plain words) shows what the project has and one next step: git,
gates, secret files, then CI. It works before `ravenseat init` and in a folder without git, and it changes nothing. You can
stop at any step, and no step is required.

- `ravenseat kickstart gates --apply` writes the checks it found to `gates.quick` and `gates.full`, never over gates already
  set. It reads Node/TypeScript (`package.json` scripts, `tsconfig.json`) and Python (`pyproject.toml`, `tests/`). The
  skill reads other stacks itself. For vitest, when the `test` script is itself a plain `vitest run`, the proposed quick
  test gate is the targeted form, the script with `--changed {base} --passWithNoTests` through npx (`gates.targeted`):
  a quick or delta run then runs only the tests related to the change, and `gates.full` keeps the whole suite. Not with
  `gates.targeted` false; jest and pytest keep their plain test command for now.
- `ravenseat kickstart gates` also says in one line (`Fast push proof:`, and `facts.fastProof` in `kickstart --json`)
  whether the delta proof before push (`gates.deltaProof`, `ravenseat gates --delta`, see orchestration.md) works with
  those gates, or with the gates already set: `ready` when the tests run with vitest and a quick gate is a plain
  `vitest run` (also through `npm test`); for jest, mocha, `node --test` and pytest it says "not yet" (the delta proof
  reads vitest's output only), and with no runner it knows, it says so. With gates already set to a plain vitest quick
  gate it names the targeted form you can put in its place (`facts.fastProof.targeted`). It writes nothing itself: the
  proof reads only the gate lists, the vitest config and the run's output.
- `ravenseat kickstart add [gates|secrets|ci]` proposes the step as a task (`KS-CHECK`, `KS-SECRETS`, `KS-CI`). It starts only
  when you approve it, and it uses tokens like any other task. Cancel it and the step stays declined.

The board shows the same steps under Settings, and a short line in the status bar while something is missing.

### Known bugs become gates

A bug that can happen again should be caught next time. A track says so with one line `GATE <failure class> @ <file:line>` in
`track-result.md`, and `ravenseat gate "<failure class>" [--from <task>] [--where <file:line>]` does the same by hand. It becomes a
gate task (`GATE-<n>`, label `gate`), and `gates.fromKnownBugs` decides how:

- `propose` (default): the task waits for your yes.
- `auto`: it is approved at once and runs when the queue gets to it. It uses tokens without asking.
- `off`: nothing happens.

At most three gate tasks are open at a time. The same class again adds the new place to the open task. A class you
cancelled is not proposed again.

### Red on base

The mission asks a track for red first: a test that fails before the change and passes after it. Without a check that is
only what the track says. Set `gates.redOnBase` to your test command, and `receive` checks it:

1. The track's new or changed test files run on the delivered tip. They must pass.
2. In the track's worktree, the rest of its change is taken away (changed and deleted files get their merge-base version,
   added files go), and each test file runs on its own. At least one must fail.
3. The worktree is put back (`git reset --hard` to the tip, which `receive` checked was clean).

`Red on base A: 1 of 2 ...` means it held. `RED ON BASE A: ...` names the tests that pass without the change too, or says
they fail on the tip or could not be checked. It is a warning in the receive output and a `Red on base` section in
`00-package.md`, never a stop: a pure refactor under existing tests is right to have no failing test on the base. Only
the verdict and the file names are kept (task field `red_on_base`), never the test output.

The files go where `{files}` is in the command, quoted, else at the end: `"npx vitest run {files}"`,
`"npx jest {files}"`, `"python -m pytest {files}"`. `{dirs}` is the folders of the files instead (once each, as
`./<folder>`), for a runner that runs packages rather than files: `"go test {dirs}"`. A test file is what the
test-weakening check counts as one, plus `testWeakening.testPaths`. While the setting is off, the Checks tab has a card
(`red-on-base`) with the command read from the project's own files (vitest, jest, mocha, `node --test`, pytest with
uv or poetry, Go); it is a suggestion for Claude in your own session, never a change to the config.

#### A fix needs a red test first

A fix whose test passes without the fix too, or a fix with no test at all, shows nothing about the bug it fixed, and
the same bug can come back unseen. `receive` treats these tasks as fixes, from the fields they already have: a task
with `fixes`, a QA fix (`qa_original`), a base or CI fix task (`added_by` "base gate" or "ci watch"), a task made from
a finding (`plan` `PL-FINDING-<n>`), and a task whose report has a GATE line. When red on base says `no-tests` or
`unproven` for a fix, `receive` prints one line in place of the red on base warning:

```
FIX WITHOUT TEST F: a fix task (it fixes A), and red on base says unproven: nothing shows the fix works. ...
```

The finding log gets the verdict as `test_added` (`{ verdict, files }`) and the row the status `fixed-without-test`,
which the repeat count reads. That is all by default: a warning, never a stop. `gates.redOnBaseStrict` (off by default)
is the strict mode: `merge` also stops on a fix without a proven red test (only `proven` passes, and with
`gates.redOnBase` off nothing is proven, which `ravenseat doctor` points out), and `merge <id> --allow-no-test` goes
past it on the owner's word, logged as `no-test-overridden`. The queue's agents cannot pass the flag.
The fix line is always on (it costs one line and stops nothing; `gates.fixWithoutTestWarning` is a retired setting).

### Repeats on class and area

The finding log is counted per failure class and area (`lib/findingRepeats.js`, plain JS, no tokens, no output of its
own). A class is due when it came back in 2 separate tasks in one area within 90 days, or in 3 across the project when
no single area is. Only rows with `counts: true` count; `confidence: low` and the class `other` never do. An incident
whose row is `fixed-without-test` weighs twice (the verdict is read from `test_added` again; an old row whose
`test_added` is a path or a list reads as verdict null and counts once), but a repeat always needs two incidents.

**Guard failed** is the one important gap: the class back in an area where a guard for it was already in place (an
active registry entry with `against.class`, a done gate task proposed from the log, a row that names its guard), after a
fix there with a proven red test, or after an untested fix when either one is H. It gives the card "A guard did not
hold" on the Checks tab and the red marker, until a newer guard or a fix with a proven red test is in place there.
`learning.guardFailedMarker` off keeps the card without the marker.

**Proposals** (`learning.proposals`, off by default, one setup tip and one Checks card) turn a due class and area into
one gate task, `Gate: <class> in <area>`, always proposed, never approved here (also with `gates.fromKnownBugs` auto).
The inspection scan makes them (`ravenseat inspection` and the pulse, hourly; they ride on `inspection.mode on`). They
share one cap with the GATE lines and any old INSP tasks: at most 3 of these proposals wait for the owner at
a time. The same class and area again extends the open task, a done one is a guard from then on, and a cancelled one is
not proposed again.

**Catchable findings** ride on the same switch (`learning.proposals`; there is no switch of their own). An H or M finding
whose `catchable_by` is `gate`, `probe` or `test` proposes the same gate task for its class and area after a single
finding, red test first; `instruction` proposes a `Mission line: <class> in <area>` task that drafts one line for the
mission template in its report (you add the line). Both are proposals under the same cap of 3, a cancelled one is not
proposed again for that class and area, and a finding you judged `false-positive` or `duplicate` (or a review item
rejected for that reason) never feeds one. The values come from your reviewers with `review.catchableBy` on, or from an
imported review.

### Reviews you run by hand

`ravenseat xreview pack` and `import` are a manual copy-paste tool for one task, not a second review engine: they make the text to paste
into another tool or a separate session, and read its answer back in a fixed form. Nothing in this part runs on its own and it costs
Ravenseat no tokens. The review that can start by itself is [the external review](#external-review-of-the-base-branch).

1. `ravenseat xreview pack <id> [--out <dir>] [--max-bytes <n>]` writes `<id>-<sha12>.md` (default
   `<dataFolder>/xreview/`). It is bound to the branch tip's sha and holds the diff against the base (no file under
   `privatePaths`, secrets masked with the same redaction as stored agent text, cut at 150,000 bytes by default), the
   task's locked `acceptance` and `done_when`, an excerpt of track-result.md, and a header that marks all of it as
   untrusted data. It names no reviewer, model, tool or person, and asks for nothing but the fixed answer format at the
   end: one JSON object per line (`severity`, `class`, `file`, `line`, `summary`, `fix_hint`, `catchable_by`), or the
   same columns as a markdown table, or `NONE`.
2. `ravenseat xreview import <id> --source <name> <file>` reads that answer against the newest package of the task.
   Every row is checked as `finding log` checks it; one half row refuses the call with one line per bad row and writes
   nothing. Whole rows become finding log rows with the source `review:external:<name>`, stage `review` and the
   package's sha as the commit. The name is kept for you only: the task records the run without it.
3. `ravenseat xreview list [<id>] [--json]` shows per task the packages and imports (source, date, sha, H/M/L) and your
   verdict per finding; `ravenseat xreview judge <F-id> accepted|false-positive|duplicate` records one (`--reason "<why>"` with the last two).
4. `ravenseat xreview list <id> --fix-file <file>` writes the findings you did not reject as plain `file:line` lines,
   with nothing about where they came from, for `ravenseat resume <id> --reason fix --findings-file <file>`.
5. `ravenseat xreview list --sources [--json]` compares the review sources (your reviewers by type, imported reviews
   by name): per source the H/M findings, how many no other source found (unique), how many another source found too
   (overlap: the same file and class within 3 lines), and your false-positive and duplicate verdicts.
   `ravenseat xreview cost <source> --minutes <n> [--usd <x>]` records the time (and money) a run took, kept in
   `<dataFolder>/xreview/costs.jsonl` and shown beside the counts. Optional. The source names are shown only to you:
   nothing an agent reads (a mission, a prompt, a proposal, a fix-round file) is built from them.

`pack`, `import`, `judge` and `cost` refuse inside a track worktree; `list` only reads. No setting: there is no switch, since
every step is a command you type.

<a id="adversarial-review-of-the-base-branch"></a>

### External review of the base branch

Every few commits, one or two agents that did not build the work read everything that is new on the base branch with fresh eyes. You get
a short verdict and one list. It is off until you turn on `adversarialReview.enabled` ([configuration](configuration.md)); off, nothing is
counted, started or sent. You never need it: the normal reviews of each task go on without it. `ravenseat xreview now --agents <a>[,<b>]`
starts one at once, also when it is off. It was called adversarial review before, and its setting keys still start with `adversarialReview`.

Three settings are all you need: on or off, every how many commits, and who reviews.

- **What it is asked.** To read the changes and the code and docs around them, and say what is right and what is not: real faults a user would
  meet, docs that say something else than the code does, things half done or forgotten, and what is still missing. Each finding has a
  severity, a file and line and the smallest fix. Theoretical hardening and padding are left out.
- **The verdict.** At most five lines on how the work stands, what was checked and what is only assumed, and the shortest way to ready. It comes first
  in `xreview status`, in the list and on the board. It is the reviewer's opinion: nobody checks it, and nothing in Ravenseat acts on it.
  A review without one counts as before.
- **When.** At `adversarialReview.everyCommits` new commits (20, merges included), counted from the last reviewed one. The
  first time the count starts at the present tip, and again when the base branch is rewritten. Never two at a time.
- **Other starts.** `adversarialReview.starts` turns on each of these by itself, also when the count is off. Empty (the
  default): none, and the four commands below print what they always did.
  - `push`: `push-check` starts one on the commits to push, after its report. It waits for the answer for at most 30
    minutes and then goes on with one line. When the review ends sooner it goes on at once and names the list; the check
    of its findings is not waited for and starts in the next pulse. It does not wait when the session must start the Claude agent first (the start line comes in the next pulse), and it says so. Not
    with `--json`, and not in push mode `per-merge`, where no `push-check` runs. The verdict printed above the wait is
    final. With this start on, run `push-check` in the background: a foreground call can end before the 30 minutes.
  - `plan`: `plan new` and `plan edit`, when the title, the summary, the sources or the document of the plan changed. A
    change in the document alone is seen at the next `plan edit` of a plan that has had a review. Only a registered `.md`
    or `.txt` source inside the project is sent.
  - `investigation`: `receive` of a class U task: its report.
  - `dplus`: `receive` of a class D+ task: its commits.
  - A fix round and a PARTIAL delivery start none. The same text or commits are not sent twice to the same agent.
- **Who, when you choose none.** One client of another provider than every client that built the commits: a model from another
  company sees other mistakes. Codex is tried first, then Antigravity, then Claude Code, and one that is almost out of quota is passed over.
  A commit from no known task, and a plan, count as built by the client that leads the queue.
  - Turning the review on (the switch on the board, or `ravenseat settings set adversarialReview.enabled on`) says who reads the code and which company
    gets it. Until that has been said, nothing is sent. A review that was on before this version sends nothing until you turn it on once more.
  - Only that client is ever used by itself. When it is gone, almost out of quota or built some of the commits, no other company gets the code: the review is left
    out, one line says why, once, and the count stands. The same goes when there is no second provider here.
  - It uses its own default model, since Ravenseat cannot tell for sure which of its models is the strongest. Codex gets at least medium effort
    for this run, also when your own Codex settings ask for less. Antigravity uses its own effort, since the words its option takes are not verified.
- **Who, when you choose.** `adversarialReview.agents`: one or two of `claude`, `codex`, `antigravity`, `opencode` and `grok`, also the one that built the code. Settings and `xreview status`
  then say in a few words that it is of the same provider; nothing is refused for it. One that cannot run here is refused with the reason, and the line names
  another one that can and the company that gets the code.
  - A model and an effort: choose them on the Routing tab, or with `ravenseat route adversarial codex <model> --effort high`. They belong to one
    agent and are stored with it, in `clientRoutes.adversarial` in place of the list. Two agents take neither: each uses its own usual model and
    effort. To set one, choose one agent. `xreview now --agents` with that one agent uses its saved model and effort too; another agent, or two,
    use their own. The first line it prints names the model.
  - OpenCode and Grok are only used when you name them, never picked or suggested. OpenCode runs models of many companies, so its company is the
    provider in the model's name: `anthropic/claude-x` is Anthropic. The same goes for code that OpenCode built. For a provider that is not Anthropic,
    OpenAI, Google or xAI, or a model with no provider in its name, the result says that the company cannot be told. It is never guessed.
    All of this holds for [an agent of your own](../clients.md#add-an-agent-of-your-own) too.
- **How they run.** When Claude Code leads the queue, the orchestrator starts the Claude agent (type `reviewer-challenger`) from an `XREVIEW START` line. When another client leads,
  it is started in the background with `claude -p` and only tools that read (not tried with a real Claude Code yet). Codex is started in the background with
  `codex exec --sandbox read-only`, or with full access where that sandbox does not start (below). Antigravity is started with `agy -p`, with full
  access, and is told to change nothing. OpenCode and Grok are started as a run of their own (not tried with the real programs yet). They have no sandbox: they are told to
  change nothing and an edit they ask to make is refused, but nothing stops them from writing without asking. When Antigravity leads the queue nothing can run on its own, so an `XREVIEW RUN` line
  gives the orchestrator the command that runs it. An answer that is cut off, or a run where a tool was denied, is a missing answer.
- **What is sent.** Every agent gets the same package and never the other's answer. Files under `privatePaths` are left
  out and secrets are masked. The secret check reads the commits in the range and every line that is sent, also removed
  and unchanged ones, and it knows a part of a private key from the file it stands in. When it finds something, or does not finish, no code is sent and a line names the place.
  `ravenseat secrets ignore <code>` sets a false alarm aside, and `xreview now --from <commit>` starts after it. A line
  with a value set aside is not sent: a fixed text stands in its place, so another secret on the same line stays here too.
  A large range is split by folder into at most three parts of 150,000 bytes, tests and docs last, and what was left out
  is named. In a review of commits the agent is also told where the project is, so it can read the code around the changes, and not to open
  `.env` files, keys or `privatePaths` there. For Codex and Antigravity that is an instruction, not a block. Claude, when another client leads, is
  started with rules that deny it those files (not tried with a real Claude Code yet); when `privatePaths` cannot be read, or the project's path has a
  character such a rule cannot hold (a parenthesis, `[`, `]`), it gets no project folder. What an agent opens there goes to its company as it is, not masked. A
  review of a plan or a report gets no project folder. The answers are kept in the data folder, outside the packages; an agent is not pointed at the other's answer,
  but the Codex sandbox does not stop it from reading that file.
- **Where it goes.** With `codex` the code is sent to OpenAI, with `antigravity` to Google and with `claude` to Anthropic (when Claude Code leads, it stays with the provider of your session). The read-only sandbox stops
  Codex from changing files. It does not stop it from reading other files on your machine, `.env` files and
  `privatePaths` too, and your own Codex settings still apply. Choose it only if you would run Codex in this project yourself.
  On some Windows machines that sandbox does not start, and Codex could then read nothing. Ravenseat checks this, runs Codex with
  full access and tells it to change nothing: an instruction, not a block. `xreview now` and the list say so. Antigravity always
  runs that way, and `xreview now` says it too. When another client leads, it also says that `claude` sends the code to Anthropic.
- **The answer.** When all have answered, their answers are joined in one list. The same file, class and place (within 3
  lines) from both agents is one row with both names. An agent that failed, or gave no answer within 30 minutes, is named
  as missing and the other answer goes on. An answer in another form is shown as text, never dropped.
  When no waiter is running, the Claude agent's own answer can also arrive by itself, as a second wake-up besides the list.
- **The check.** Such answers mix real errors with small mistakes, so one more read-only helper gets the list and tries to
  disprove every finding in the code. It runs on `findings` in [`clientRoutes`](configuration.md) (the row Check of
  findings on the Routing tab), else on the client that leads the queue: the orchestrator then starts it from an
  `XREVIEW CHECK` line. When Antigravity leads, each pulse gives the command that runs it as an `XREVIEW RUN` line instead; when it is
  not run within 3 hours, the list comes unchecked with that reason. When that client wrote findings with its usual model, another of its models checks them. Codex and Antigravity have
  no list of models here: then another client that built some of the commits checks them, since its company has had that code already, else the leader's usual model does.
- **The verdicts.** For each finding the helper says confirmed, exaggerated (real, but rare or harmless), false or known, its
  own severity and a file and line as evidence. A place that is not in the last commit reviewed does not count. The verdicts are
  stored as `ravenseat xreview judge` stores them (accepted; false-positive for false and exaggerated; duplicate for
  known), so `xreview list --sources` shows how often each source is right. One without evidence gets no verdict: its
  reason is stored, and the list gives it to the orchestrator to check.
- **The tasks.** A confirmed finding the helper would build becomes a proposed task with what is wrong, the evidence, the
  effect and a recommendation. It never starts before your yes, also with `proposals.autoAccept` on.
  `adversarialReview.confirmed` set to `auto` approves it at once instead, with the helper's severity, except one that
  needs a choice of design, architecture or security, that names a protected path (`protectedPaths`) in its place or
  text, or that the queue refuses with its file. A confirmed one the helper would wait with or drop makes no task: it is on
  the list with the reason, and you ask for a task of it when you want one. One that is confirmed in a delivered task whose
  branch is not merged (the start `dplus`) makes no new task: the list says it is fixed in that task. At most five tasks are made in one pulse; the
  rest follow in the next.
- **What you get.** One `XREVIEW IN` line and one message: the verdict, a numbered list, and last what was wrong in the review. The list says what is wrong, the evidence, the effect and what to do
  (build it, wait or drop it). "As recommended" takes all of it. One that was closed or called exaggerated also shows how
  it was reported: its first severity, place and text.
- **A check for it.** When external review has confirmed the same class of fault twice within 90 days (`learning.windowDays`), in two places or
  two reviews, and the helper says a program could find it without many false alarms, the list gets one line: what a check would look for and
  the two places (or the one place both reviews named). No task or question is made of it: ask for the check when you want it.
- **When the check fails.** The helper does not start, gives no answer within 30 minutes (60 on another client) or answers
  in another form: the orchestrator gets the joint list with the reason and checks each finding itself. A real one becomes
  a task and is judged `accepted`; a false or known one gets
  `ravenseat xreview judge <F-id> false-positive|duplicate --reason "<why>"`.
- **On the board.** Settings > External review turns it on or off and sets the number of commits and the agents. The other starts and
  what a confirmed finding becomes are under **More**. An
  agent that is not ready says why and cannot be chosen. The recommended one is marked, with the reason. While it is on, the top shows `Review 6/20`, or
  `Review running, 1 of 2 in` (`Review 1/2 in` in a narrow window). A press shows the last result with its verdict first, what is not in it
  (a missing answer, one that is not in the asked form, files left out for size), who gets the code and where it goes,
  and Run now, which is the same as `xreview now`. When Claude leads, a review started there gets its Claude agent at the next pulse. The last results are listed under Checks > In place.
- **When nobody answers.** The count stands, one line says why, and the next try comes after 5 more commits or with
  `xreview now`.

A review never stops a merge, a start or a push, whatever it finds (only `push-check` waits for one, see above), and it
takes no track slot. It costs one or two agent runs, one more for the check when there are findings, and one or two
wake-ups each time. `ravenseat xreview status` shows the count, the running review and the last result. `now` refuses
inside a track worktree.

### Flaky gate commands

One flaky red on a track's quick gate used to cost a whole fix round, with a new agent, while the code was fine. Now a
red `ravenseat gates --quick` (or `--full`) in a track's worktree runs only its red commands once more, on the same commit:

- Green on the rerun: the run is green, with `FLAKY: <command> was red, then green ...` on screen, `flaky` in the gate row
  and the gate evidence, and a `flakyGate` row with the track's id in the time log (`ravenseat cost` counts them under Flow).
- Red again: red as before, and `receive` gives the fix round. Stopped at the time budget on the rerun: `Not flaky:
  stopped at the time budget on the rerun`, not green.
- A command the time budget stopped is not rerun at all: a rerun gets a fresh full budget and under the same load
  usually stops again. Its line says `TIMEOUT`, and the closing line `TIMEOUT: n of m gate(s) --quick stopped at the
  time budget (900 s, ...)`; the exit code and every recorded field stay "not green", as for a red run.
- No rerun on a tree with uncommitted tracked changes, and a rerun that moves HEAD or leaves tracked changes is red: a
  green result must be bound to exactly the commit it checked. The tamper checks (the evidence store, git hooks and
  config) run after the rerun, so a rerun never turns a tampered run green.
- At most one rerun per gate run, never a loop. A run in the main checkout is not rerun here: the base gate has its own
  flaky check (`baseGate.flakyRerun`).

When `receive` runs the gate and it was flaky, it says `FLAKY <id>: <command> ...` with how often the command has been
flaky on this track, keeps `flaky` and `flaky_times` in `gate_check`, files a finding per command (the same title as
the base gate's, so a command that is flaky again counts on the same finding) and adds a `Flaky gate commands` section
to `00-package.md`. A command that was flaky on the same track before still counts as green; the count says so.
`gates.flakyRerun: false` turns the rerun off.

**A red full or quick run reruns only its red test files** (`gates.flakyRerunFiles`, default on). Rerunning `npm test`
means the whole suite again, so a `--full` run (in a track or in the main checkout, where the push proof comes from), and
a `--quick` run when the failing files of every red command are known, reruns only the test files that failed, once, on the same commit, in the same run: `FLAKY CHECK: running only the 2 red test
file(s) ...`, then the gate command with the files (`npm test -- a.test.ts b.test.ts`).
A quick run never reruns a whole command that took 60 seconds or more: when its failing files are not known, the red
stands.

- Green on the rerun: the full run is green with `flaky_files` = the files (and `flaky` = the command, as before) in
  the gate row and the gate evidence, one `FLAKY: <file> ...` line per file, and in a run that records evidence a
  finding per file (`Flaky test file: <file>`, counted up when it is flaky again; filed after the tamper checks, so a
  tampered run files none). The push check accepts it and prints `FLAKY: the full gate at <sha> was green only after a
  rerun of n red test file(s) ...`.
- Red again: red, with `Red test files (n): a, b, ... Run only them: <command>` (every file, `+N more` past ten), and the
  evidence records the files that were red twice, so a fix in tests only can be proven with `ravenseat gates --delta`.
  The files that did pass this time are still named: a `FLAKY` line and a finding each, `flaky_files` on the red entry,
  and push-check (also on a delta proof against that run) names them.
- No rerun, with `No file rerun: <why>. The full red stands.`: the failing files are not known (only a plain vitest run
  whose output accounts for every failure names them; other runners keep the full red), a command stopped at the time
  budget, the tree has uncommitted tracked changes, or there are more than `gates.flakyRerunMaxFiles` (10) red files.
- Green needs every rerun to show each file as passed, HEAD on the same commit and a clean tree after it; the tamper
  checks run after the rerun. Only vitest's own lines count: a `FAIL` or check mark line a test prints in its console
  output names no file, every failing file needs vitest's per-file line with failures (or the suite form of its `FAIL`
  line), and the count must match the summary. A red rerun counts only when its output names exactly the files it did
  not show as passed.

### Green, but no tests ran

A green gate that ran nothing is the quietest false green: a test filter that matches no test, or a runner that exits 0
when it finds no files. `ravenseat gates` reads the tail of each green quick or full gate command, and `receive` the tail
of a green done command, for the zero-test line of the common runners (vitest and jest "No test files found" or a
`Tests 0` summary, mocha "0 passing", pytest "no tests ran" or "collected 0 items", go "no test files", cargo "running 0
tests", rspec "0 examples", unittest "Ran 0 tests"). A positive count in the same tail ("12 passed", a go `ok` line)
cancels it, so a run where only some files or packages have no tests says nothing.

A hit is a caveat, never a stop: a `NOTE: green, but no tests ran` line from the gate run and one `NOTE <id>:` line at
receive, `zero_tests` in the gate evidence entry, `zeroTests` (which gate, which runner, which signal) in `gate_check`
or `done_check`, a `Green, but no tests ran` section in `00-package.md`, and a small neutral "no tests ran" badge on
the card in Review and Built with a `Tests` fact in the panel. There is no setting: it only adds text (a docs-only
task can be green with no tests, and the owner decides what it means), and nothing here can stop work.

### A test commented out

A track can also get green by commenting out the one test that fails. The `WARN test weakening:` line at `receive` counts
it (`1 commented-out test`), and the `Test weakening` section in `00-package.md` names the file and the test. It covers
JS and TS test files: an `it(...)` or `test(...)` with a name that ran at the base and is only a comment (`//`, or inside
`/* */`) on the branch. A test that was moved, renamed, re-indented or rewritten as `it.each` gives no warning, and
neither does one that was commented out before. A test that is simply deleted from a file that keeps others is not
reported, since merged and rewritten tests look the same.

It is a warning for the reviewer: it never stops a receive or a merge, asks the owner nothing and has no setting of its
own (`testWeakening.enabled` false turns the whole check off).

### A limit on new test lines

Tests tend to grow faster than the code they cover, one task at a time. So a task has room for this many new test lines:

    the larger of 100 and half of its new code lines, plus 40 for each fix round the queue has recorded

A fix round that this limit started itself gives no 40, so a task sent back for its size has to get smaller.

- **Counted as tests:** test files (`*.test.ts`, `test_*.py`, `*_test.go` ...) and every text file under a test folder, so
  test data too, also under `fixtures`, `mocks`, `testdata`, `__snapshots__` and `cypress`. Removed test lines give room back.
- A test file with a code ending counts also when git calls it binary (a NUL byte, UTF-16). Any other test file with a NUL
  byte in it (an image) is not counted, and the review package names it.
- **Counted as code:** new lines in code files. A line whose text was also removed in the same change is moved, not new.
- **Counted as neither:** lock files, `.snap` and `.ambr` snapshots, docs, the changelog, and data files outside the test folders.
- A blank line counts as nothing, and a long line counts once per started 120 characters.

Only the task's own changes count, also after the base branch was merged into it. The precheck and `receive` make the same
count, `receive` also for a PARTIAL delivery; merge never does. `testWeakening.room` decides what happens over the limit: `"warn"` (the default) prints one
message, `"stop"` makes the precheck red and lets `receive` send the task back in a fix round, `"off"` counts nothing. The
message says how much room there is, names the three largest new tests, and lists the ways out: join cases into one table,
drop a case nobody asked for, or remove an old test that covers the same.

No flag, no task field and no mission text gives one task more room; only the owner can change the setting. When the
diff cannot be read, one line says so and nothing stops. `receive` keeps the numbers on the task (`test_room`; a task
without it was not counted, which is not the same as 0), and the `Test room` section in `00-package.md` lists the titles
of deleted tests. Known gaps: comments count as lines, and Rust tests inside `src/` count as code.

### Reuse and scope notes

Parallel tracks tend to write the same helper again, open a folder nobody asked for, add a second library for a job
the project already has one for, or wander outside the files the task named. None of that is wrong for sure, so
`receive` only states the facts: one `NOTE scope` line with a count per kind, and a `Reuse and scope` section in
`00-package.md` with every fact, which the reviewer weighs (`duplication` and `scope-drift` are the finding classes for it). Nothing stops, nothing gets a red
marker, and no agent or token is used: it is `git grep`, `git ls-tree` and `git show` on the merge base.

```
NOTE scope (A): 2 names the base already defines (reuse), 1 new folder, 1 dependency for a job the project already covers, 7 of 9 changed files outside the task's files (drift). Facts for the reviewer, never a stop: each is in 00-package.md (Reuse and scope), or ravenseat receive A --all prints them.
```

When a reviewer finds that a part you approved is left out, the finding stays open and asks you one question: keep it as delivered, or fix it.
Only the merge of that task waits for your answer.

A single fact keeps its own line, and `ravenseat receive <id> --all` prints the line of each fact (the lines that stop
or ask for something, such as `CATALOG`, `OWNERSHIP` or `HOTSPOT`, are always whole and come before the notes):

```
NOTE reuse (A): isObject (new in lib/b.js) is already defined in lib/a.js:3, lib/c.js:12. Reuse it, or say in the report why it differs.
NOTE new folder (A): newmod/ (2 files) is not on the base. A new module boundary is an architecture choice: was it an owner question?
NOTE dependency (A): dayjs in package.json, and the project already has moment for dates and times.
NOTE drift (A): 7 of 9 changed files are outside owned_files, shared_patch and reads, in 3 folders the task does not name (cli, docs, lib/x).
```

- **Reuse**: a name the delivery defines on an added line in a JS or TS file (a top-level
  function, a `const` holding a function, a class, `exports.x =`, an entry of `module.exports = { ... }`) that the base
  already defines in another file. A use of the name does not count, nor a test file, a name the same change removes
  (a move), a name under three letters, or `main`, `run`, `setup` and a few other names every script has;
  `scopeNotes.ignoreNames` adds your own. At most 30 names are looked up per receive.
- **New folder**: a file added in a folder the base does not have, at depth 1 or 2. Only the shallowest new folder of a path is named. A folder the task planned is
  left out: `owned_files`, `shared_patch` or `reads` hold it or a path in it, or the title or mission names it.
- **Dependency**: a new package in `package.json`, `requirements*.txt`, `pyproject.toml`,
  `Cargo.toml` or `go.mod` whose job the same manifest already has a package for. The groups (dates, HTTP,
  validation, helpers, test runner, logging, ids, Rust HTTP, dates and arguments, Go routers and logging) are data in `dependency-purposes.json`, each with examples a test runs. It also sees a manifest the task owns,
  which the dependency file guard does not.
- **Drift** (`scopeNotes.drift`): how many changed files lie outside `owned_files`, `shared_patch` and `reads`, and the
  folders among them the task does not name. A task that names no files gets the number of folders it touches
  instead, from two folders. Off in lite, where no task names files (set `scopeNotes.drift` to `true` to turn it on).

Reuse, new folder and dependency are always on (their settings were retired in the settings cut), and drift is on by
default in full mode, since each is only a fact:

| Part | Friction | Default and why |
|---|---|---|
| Reuse | One line per name, only when the base defines the same name in another file; a common name can be a false match | On: the most common duplication, caught with no index and no agent. A name that keeps matching goes in `ignoreNames` |
| New folder | Rare; one line | On: an architecture choice nobody asked about shows before the merge |
| Dependency | Only when a manifest changes | On: two libraries for one job are cheap to stop now and costly later |
| Drift | One line per receive when files lie outside the task's own | On: the merge's drift warning, but with numbers and earlier. It is a number, not a stop, since `owned_files` is often a rough guess |
| Ignore names | None; it only narrows | Empty list (`scopeNotes.ignoreNames`); the folder depth is fixed at 2 |
| Gap review on large drift (V6) | One more reviewer run, only for a delivery where at least `driftGapFiles` changed files and over `driftGapShare` % of them lie outside the task's files and reads; the reviewer list gives the reason line | `scopeNotes.driftGap`, off: it costs a reviewer run, and `owned_files` is often a rough guess. Full mode only |
| Write warning for drift (V7) | One note per file while a track writes outside its files and reads, never a denial; a track may still stop and ask, which costs time when the files were a guess | `scopeNotes.driftWarn`, off: it can slow a track down. Full mode only |

Two guards build on the drift fact, and both are opt-in. With `scopeNotes.driftGap` on, receive adds the gap reviewer
(`reviewer-gap`, which compares the delivery with the mission point by point) when a change drifts far: at least
`scopeNotes.driftGapFiles` (4) changed files outside the task's files and reads, and over `scopeNotes.driftGapShare`
(40) percent of them. With `scopeNotes.driftWarn` on, the write guard gives a track one note per file while it writes
outside its files and reads; the note says not to stop for it alone and to name the file in the report. Neither fires
for a task that names no files (usual in lite). The Checks tab offers each as a card, and a card rises from low to
medium when the finding log shows scope drift three times in one area within 30 days, never in lite. How often the
gap reviewer pays off shows in `ravenseat helpers` (its runs and findings per run).

The notes say what a delivery did. What the project already has, which helpers to reuse and which design choices
hold is written down once, in the project catalog `docs/queue/catalog/` (`ravenseat catalog init|show|check`, and
only the owner accepts a choice): see [The project catalog](../catalog.md). The part of it that meets a task's files goes
into the task's mission and its review package, next to these notes, so the track knows before it writes and the
reviewer checks against the same text ([the excerpt](../catalog.md#the-excerpt-in-the-mission-and-the-review-package)).
