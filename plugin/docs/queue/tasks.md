# Work queue reference: tasks

> "Fix the trial banner showing up for existing paid subscribers. Add a regression test for a paid subscriber and keep the
> banner visible for an active trial. Leave billing rules and email reminders alone."

That is a complete order. You say what should change, what should stay and how you will know. Claude turns it into a card
and fills in what the queue needs to run it.

Part of the [work queue reference](../queue.md). The task fields, task links, the description, tasks for another client and GitHub issues.

## From your words to the card

| On the card | Comes from | For this order |
|---|---|---|
| `mission` | You, made self-contained by Claude | The bug, the test you asked for, and "leave billing rules and email reminders alone" |
| `acceptance` | You, one criterion per line | "A paid subscriber never sees the trial banner"; "An active trial still shows it" |
| `owned_files` | Claude, from searching the code | The banner and its test |
| `reads` | Claude, from searching the code | The file that says who has paid, which this task must not change |
| `class`, `value`, `content_min` | Claude in full mode, defaults in lite | `K`, ordinary code |
| `done_when` | Optional, agreed with you | The command that runs the banner's test, or nothing |

Ask "Show me the card before it starts" and correct it in plain words. After the start, `acceptance` and `done_when` are
[locked](done-command.md#the-finish-line-is-locked-after-the-start).

### Belongs to, or waits for?

Two tasks can belong to the same plan and still run at the same time. Only some fields hold a task back:

| Field | Says | Holds the task back? |
|---|---|---|
| `plan` | It belongs to this plan, and reads the plan's documents | No |
| `depends_on` | Another task must be finished first | Yes, until that task is done |
| `waiting_on` | You must answer first | Yes, until you answer |
| `owned_files` | It may change these files, and no other running task may | Yes, while an active task owns one of them |
| `reads` | It builds on these files and leaves them alone | Yes, while an active task changes one of them, unless `reads.mode` is `warn` |
| `acceptance`, `done_when` | What finished means | No. They are checked at the end |

If the banner fix and the signup page are both part of the trial plan, give both the same `plan`. Add `depends_on` only
if one needs what the other builds.

## A task

```json
{
  "id": "AUTH-3",
  "title": "Rate limit on the login endpoint",
  "domain": "auth",
  "class": "K",
  "mission": "Self-contained description of what to do and how to verify it.",
  "value": 7,
  "content_min": 60,
  "depends_on": ["AUTH-2"],
  "waiting_on": [],
  "owned_files": ["src/auth/rateLimit.ts", "src/auth/__tests__/rateLimit.test.ts"],
  "owner_db": [],
  "shared_patch": [],
  "project": "auth",
  "feature": "Login",
  "plan": "PL-AUTH-1",
  "sources": [{ "path": "docs/auth-plan.md", "anchor": "§ 2", "role": "plan" }],
  "source": "review of AUTH-2, finding M1"
}
```

| Field | Meaning |
|---|---|
| `id`, `title` | Unique id and title |
| `description` | Optional: a short summary of the task, written by a person for people (one or two sentences, about 320 characters). The board's detail panel shows it at the top, in place of the summary it otherwise derives from the mission, and `ravenseat info` shows it under the title. The agent never sees it: the track block and the mission are the same with or without it. Set it with `add ... --description "…"` (one task) or `"description"` in the task file, and change it with `edit <id> --description "…"` or the board's Edit form; `--description ""` (or `null` in `--json`) removes it. Text only, trimmed; a line break is allowed, as in the title. A longer one is saved with one `WARNING` line (see [The description](#the-description)) |
| `domain` | Domain; limits how many tracks run in the same domain (`maxPerDomain`) |
| `class` | `K` code, `D` database, `D+` high-risk database or security, `U` investigation (no production code) |
| `delivery` | Optional: what the task hands in. `code`: commits and a merge. `report`: `track-result.md`, no commit and no merge (reviews and investigations too), received whatever the class. `code-and-report`: both; without the report `receive` counts it as PARTIAL. Left out, class `U` hands in a report and every other class code. `add` and `edit` refuse another value. The mission says what to hand in, and a read-only client can take a `report` task of any class. Set it in the task file or with `edit <id> --json '{"delivery":"report"}'` |
| `mission` | The mission text, or the path to a mission file (one line, for example `scripts/.queue/mission/<id>.md`, the form the board and `batch pack` write). Must be self-contained: the track agent knows nothing else. A task with no documents keeps its whole text here. When `add` or `edit` gets an inline text longer than 16000 characters (fixed), the text moves to `mission/<id>.md` in the data folder and the field stores that path, with one `NOTE: <id>: the mission (<n> KB) was moved to <path> ...` line (`missionMoved` in `--answer-json`). The agent reads the file exactly as it read the text. A file that already holds other text is never overwritten: the mission then goes to the next free `<id>+2.md`, `<id>+3.md`, and the line names both. A file that already holds the same text is reused. Every step copies the text byte for byte; a mission with invisible or control characters (bidi overrides U+202A-U+202E and U+2066-U+2069, zero width, C0/C1 controls other than tab and newline) gets one `WARNING: <id>: the mission has invisible or control characters: U+202E (bidi, line 3) ...` line at `add`, `edit` (when it sets the mission), `batch pack`, `cloud-package` and `cloud send` (on stderr), and `the prompt has` at fill and resume. Only code points are printed, never the character; it stops nothing. In a JSON field `\u202E` is the character itself; write `\\u202E` to keep the escape as text |
| `value` | Value 1 to 10, used for ranking |
| `content_min` | Estimated minutes |
| `depends_on` | Task ids that must be done first |
| `waiting_on` | Registered owner question ids that block the task from starting and from merging (also when started with `--force`) until answered |
| `merge_waiting_on` | Optional: registered owner question ids that let the task start, build, run gates and be reviewed, then hold `ravenseat merge` until every named question is answered, and one with the choices "Merge it" and "Change it" with a clear yes (any other answer holds until a fix round has delivered a new commit, or "Merge it" is recorded); shown in `ravenseat decide` and on the board under Decisions. Set it with `ravenseat edit <id> --json '{"merge_waiting_on":["<question>"]}'`, not in an added task: `add` drops it |
| `owned_files`, `owner_db` | Files and DB objects the task owns exclusively while it runs. A file another active task (running, in review or picked) owns stops the merge (exit 4, `--allow-guard` overrides and is logged); `receive` and the pulse say it early. A hotspot can never be in `owned_files`. In `owner_db`, `users` and `public.users` are the same object, and `fn(uuid)` the same as `fn` (another schema, like `auth.users`, is not). `merge` keeps the files a task actually changed in `changed_files`; `add` names files that earlier tasks changed together with the new task's files (OWNERSHIP HINT), so they can be owned from the start |
| `hotspot_patch` | Optional: the hotspots (`hotspots` in `queue.config.json`) this task may change, agreed by the owner. Only one active task can hold the same hotspot (a start conflict). Without it a hotspot change stops the merge, and the track writes a wiring spec instead |
| `shared_patch` | Shared functions the task changes in patch form |
| `reads` | Optional: files, or folders ending in `/`, the task builds on but does not change. A task that reads a file an active task (running, in review or picked) changes waits until that task is done, and so does a task that would change a file an active task reads; two readers never block each other. With `"reads": { "mode": "warn" }` in `queue.config.json` it starts anyway, and `start`, `fill` (`READS WARNING`), `explain` and the mission name the overlap. The mission lists the read files and tells the agent not to change them. Never ownership for the merge guard |
| `project`, `feature` | Project id (must exist) and feature name |
| `plan` | Optional: the plan entry the task belongs to (`PL-NAME-1`, must exist in the [plan register](../plan-register.md); `add --plan <id>` sets it). The entry's sources are the task's reading material, looked up when the mission is made (see [Task links](#task-links)) |
| `sources` | Optional: the task's own reading material, a list of `{ "path", "anchor"?, "role"? }` with the same shape as a plan entry's sources. It narrows the plan entry to the part this task needs and replaces the entry's sources in the mission. `path` is relative to the project root, with `/`, without `.` or `..` and without a line break; `anchor` is one line (`§ 2` or heading text); `role` is `plan` (the default), `investigation`, `spec`, `decision` (a large plan's decision section), `history` or `reference` (the last two are checked but not read). `add` and `edit` refuse a bad shape (`Nothing added: T1: sources /etc/a.md: must be relative to the project root (e.g. docs/…)`); a file that is missing is a link warning, not a refusal. `edit` replaces the whole list, and `[]` or `null` removes it. Set it in the task file, or with `edit <id> --json '{"sources":[...]}'` |
| `source` | Optional: the task's origin, where it came from (`"review of AUTH-2, finding M1"`, `"owner 18.11"`, `"docs/auth-plan.md § 2"`). Free text, never checked as a path and read by nobody: the mission prints it in the track heading only. Reading material goes in `plan` and `sources` |
| `client`, `runner` | Optional: the coding client that runs the task, `claude` (the default when it is left out) or `codex`; `runner` is the same field by another name and is stored as `client`. `add` and `edit` refuse another value with the known list (`unknown client "x" (known: claude, codex)`), and `edit` cannot change it while the task is running, picked or in review. Claude Code as the orchestrator only starts `claude` tasks as its agents: a task for another client waits for a person, also with `start --force`, unless `clients.<id>.autoLaunch` is on; `cloud` never takes it (see [Tasks for another client](#tasks-for-another-client)) |
| `client_routes` | Optional: which client runs this task's reviews and triage, the same map as the setting `clientRoutes` and before it, such as `{ "review": "codex" }`. It sends the task's code to that client's company. An unknown client is refused, a track cannot set it with `edit`, and such a task is not packed or folded ([Reviews and triage on another client](configuration.md#reviews-and-triage-on-another-client)) |
| `type` | Optional: one of [your own task types](configuration.md#your-own-task-types), a name on top of the class. `add` gives a task with a type and no class the class the type builds on. A new task without a type gets the first one whose `match` fits its labels or files; `none` means no type. An unknown or broken type is one line in `add`, `show` and `doctor`, and the class decides. The rest of a split task keeps the type, tasks of different types are not packed or folded together, and a track cannot set it with `edit` |
| `model` | Optional: provider-agnostic model identifier for this task (for example `sonnet`, `opus`, `pro`, `gpt-5`). Overrides `models.byClass` and the client's default model; arbitrary values survive in `queue-fill.json` as `task_model` while Claude in-chat lines keep the Agent alias filter. Set it with `add ... --model <name>` (one task), `edit <id> --model <name>` or the board's Edit form; `--model ""` (Default in the form) removes it. The open card's "Runs with" line says which model and effort a waiting task will start with and where each comes from: task, task type or default |
| `effort` | Optional: reasoning effort level for this task (`low`, `medium`, `high` or `max`). Overrides `models.effortByClass` and the class default (`D`/`D+` high, `K`/`U` medium); printed on start lines only when explicitly set. Set and removed like `model`, with `--effort <level>` or the board's Edit form |
| `batched` | `true` for tasks below their class size, at any value: they go to the batch queue (`ravenseat batch`) instead of their own track. Approving such a proposal does not start it: it starts when packed, or alone after `edit <id> --json '{"batched":false}'`. With `autonomy.transitions` `safe` or `full` the pulse and `fill` pack by themselves: a group at its lower target (when only the cap of 6 files is in the way, its largest package under the cap), or one whose oldest task has waited over 24 hours (a lone one then starts by itself). `ravenseat batch pack` packs earlier. `ravenseat undo` takes an automatic pack back; its tasks get `pack_undone` and are not packed automatically again. A pack takes the lowest `max_fix_rounds` (a task without one counts with `maxFixRounds`) and needs intake triage when a part did. A report is never packed with code, nor a task that is held, parked, blocked or has run before |
| `done_when` | Optional: a shell command (one line, at most 500 characters) that must exit 0 in the track's worktree for the track to count as done, e.g. `npm test -- src/x.test.ts`. The mission tells the track to run it before it reports; `receive` and `merge` run it again (see [the done command](done-command.md#the-done-command-and-the-fix-round-cap)). `null` in `edit` removes it. A proposal with it is never auto-accepted |
| `acceptance` | Optional: a list of 1 to 10 short criteria (one line each, at most 300 characters), set with `ravenseat add ... --accept "..." --accept "..."` (one task) or `ravenseat edit <id> --accept "..."` (replaces the list). The mission copies them under "Acceptance criteria (fixed, do not change)", `ravenseat info` and the board's detail panel show them, and the main reviewer answers MET / NOT MET / UNCLEAR per criterion when it runs, else `reviewer-gap` (it comes even while the helper is off, `helpers.reviewer-gap.acceptance`; not on a class K task that skips review with `review.classK` off). Locked after the start, like `done_when` (see [the lock](done-command.md#the-finish-line-is-locked-after-the-start)). `null` in `edit` removes it |
| `risk_first` | Optional: the riskiest assumption in one line (at most 300 characters), set with `ravenseat add ... --risk-first "..."` (one task) or `ravenseat edit <id> --risk-first "..."` (`""` removes it). The mission tells the track to test it first and to stop with PARTIAL and one owner question if it fails; the board's detail panel shows it. Locked after the start, like `acceptance` (see [riskiest assumption first](plan-quality.md#riskiest-assumption-first)) |
| `no_criteria_reason` | Optional: why the task has no `acceptance` and no `done_when`, set with `ravenseat add ... --no-criteria-reason "..."` (one task) or `ravenseat edit <id> --no-criteria-reason "..."` (`""` removes it). It quiets the missing-criteria warning (see [checks before a task starts](plan-quality.md#checks-before-a-task-starts)) |
| `shaped` | Optional: the answer to the shape-first question when a large request was not shaped first: `skipped` ("build it all now") or `smallest` ("the smallest version first"). Set by `/add-to-queue`; it only records the choice (the question is always offered for a split of more than 5 tasks or one that meets a sensitive zone, unless the work already has a plan entry) |
| `max_fix_rounds` | Optional: this task's fix-round cap, a whole number 0 to 20 (0 = no fix round without the owner); overrides `maxFixRounds` in `queue.config.json` (default 3). `null` in `edit` removes it |
| `fixes` | Optional: the task id (or a list of ids) this task fixes. `add` and `edit` refuse an id that is not in the queue (or in the same add) and a task naming itself; stored as a list, and `[]` or `null` in `edit` removes it. `ravenseat info <id>` shows `fixes` and `fixed by`, and `ravenseat state` lists the open fix tasks as `fixLinks`. `qa deviation` sets it on the fix task it creates. The benchmark (`bench/`) counts it as a defect after merge |
| `gate_check` | Written by `receive`, never by hand: ravenseat's own quick gate run on the delivered tip (`ok`, `kind`, `tip`, `at`, `ran`, and `evidence_at` when a green gate evidence entry for that exact tip was reused; `flaky` and `flaky_times` when a command was green only on the rerun, see [Flaky gate commands](checks-and-gates.md#flaky-gate-commands); `zeroTests` when a green command ran no test, see [Green, but no tests ran](checks-and-gates.md#green-but-no-tests-ran)). The track's own `RESULT gates=` is informational only; a red `gate_check` opens the blocker `gate-red` and a fix round (see orchestration.md, The gate evidence) |
| `wiring` | Written by `receive`, never by hand: the wiring spec's items, one per `WIRE <file> \| <what>` line in `track-result.md` (a line counts only when it starts with `WIRE `, after an optional list marker, and has a ` \| ` or a path first; a sentence that wraps onto a line starting with the word is prose) (`id` W1, W2 ..., `file`, `text`, `status` open, done or rejected, `added`, and when closed `commit` or `reason`, `closed`, `by`). `set <id> done` and the done step of `merge` refuse while one is open; `wiring` closes them (see orchestration.md, "The wiring spec stops done") |

`add` warns about a field that is neither in this table nor one the queue writes itself, and names the nearest known
field (`WARNING: T1: unknown field "owns"; the queue does not read it (did you mean owned_files?).`). The task is added
as given, so fix it with `ravenseat edit`. A field only the queue sets (`blocks`, `started`, `branch`, `triage`,
`attempts`, `approved_by`, `remarks`, `bonus` and the rest of its own records) is dropped, whoever adds, and one line
names it (`WARNING: T1: added without blocks, started: only the queue sets these fields.`; `droppedFields` in
`--answer-json`). Text for the track goes in `mission`, or later in `ravenseat edit <id> --bonus "<text>"`.

### Tasks for another client

With Claude Code as the orchestrator, a task with `"client": "codex"` is never run by one of its agents. With
`clients.codex.autoLaunch` on, `fill` starts it in the background as a Codex run of its own, any class. With it off (the
default) a person runs it in Codex. (When Codex is the orchestrator, `fill` starts its own tasks the same way; see
[clients.md](../clients.md).) With it off:

- `ravenseat next` and `fill` leave it out (its slot goes to the next task) and print
  `WAITING FOR CLIENT <id>: waiting for codex: not started as an agent here; the owner picks and runs it by hand (ravenseat pick <id> --by "<who>" prints the command).`
  (always printed). `show --full` gives the same reason. `start <id>` and `fill --ids <id>`
  refuse it, also with `--force`, and `cloud` never counts it as suitable.
- `ravenseat pick <id> --by "<who>" [--scratchpad <dir>]` picks it as any task and does the CLI steps itself: the worktree
  `.claude/worktrees/queue-<id>` on `queue/<id>`, the mission in the client's wording (for Codex: full access, the
  report is the final message) and `prepare-track`. Without a scratchpad the files go in `queue-track/<project>` in the temp folder. A
  branch or worktree that is already there is reused only at the base commit; otherwise pick stops with one line and
  picks nothing. When a step fails, its error is printed and the worktree is left. It then prints the one step you do
  in the client, with full paths. For Codex that is the exact command, with full access, quoted for bash or PowerShell,
  not cmd: `codex exec --sandbox danger-full-access -c approval_policy=never --cd '<worktree>' --output-last-message '<scratch>/<id>/a<N>/track-result.md' '<prompt>'`.
  The prompt points Codex at the mission file and asks for the report as its final message, with the RESULT line
  first; Codex writes that message to `track-result.md`, where `receive` finds it.
- With the Claude Code plugin alone, `ravenseat` is on PATH only inside Claude Code; after `node scripts/install.mjs --user`
  it is on your own PATH too, so a new terminal finds it. The `terminal` row of `ravenseat doctor` prints the full `node`
  command for your own terminal, and its `clients` row says whether the client's program is on PATH, installed but
  waiting for a restart, or not found.
- Delivery is the usual path: `ravenseat deliver <id>`, then `receive`, which reruns the gates as for any track, and the
  review and merge checks by class. Nothing is relaxed for another client. A fix round (`resume`) writes the mission
  with the task's client too.
- The batch queue keeps the client: `batch` groups tasks by project, class and client (a group for another client
  ends with `client <id>`), and `batch pack` refuses parts of different clients. A pack of one other client carries
  that client, so it waits for that client as its parts did.

Codex and Antigravity write code and commit in the task's worktree with full access to your machine, so every class fits.
The Codex flags were checked against codex-cli 0.179.0; with another version, check `codex exec --help` first (see
[clients.md](../clients.md)).

### Files you work in yourself

`ravenseat pick --area "src/auth/**" --until tomorrow` keeps those files for you. No agent and no mission come with it: a
ready task that would change a file there waits, and `next`, `show` and `start` give the reason `you work in src/auth/**
until 28 Dec 23:59`. The answer says how many ready tasks wait and how many are not affected.

- **Paths:** a folder (`src/auth/**` or `src/auth`), a file, or a glob (`src/**/*.test.ts`). Quote them, or the shell may
  expand them first. More than one path is fine. When nothing matches yet, the area is kept and the answer says so.
- **`--until`:** `today`, `tomorrow`, `"tomorrow 12:00"`, `15:00` (the next one), `2026-12-30` (that whole day) or an ISO
  time. Without it: the end of today. The area ends by itself then; `ravenseat release <id>` (or `release "src/auth/**"`)
  ends it sooner. The same `pick --area` again moves the end.
- **`--by "<name>"`** names someone else in the reason: `Kari works in src/auth/** until …`.
- **What it does not hold:** a task that already runs, is in review or is picked goes on (the answer names it and its
  files there), a task that only reads there, and a task that lists no files, since the queue cannot tell where it works.
  A task that already runs can also still add a file in the area to its own (`edit <id> --add-files`).

It uses the ownership check, not a lock of its own, and stands under "outside the queue" in `ravenseat show`. Your own
commits go out with the next push as before; `ravenseat push-check` names them. It says "your commit" when the author's
email is the one your git uses here, and names the author of any other commit that is not from the queue.

### Task links

A task's reading material is its plan entry's sources (`plan`, roles `plan`, `investigation`, `spec` and `decision`) and its own
`sources` (`[{ "path", "anchor"?, "role"? }]`, which narrows the plan to the part this task needs). A repo path in
`source` is origin only. The three fields relate like this:

- `plan` links to an id. The plan entry owns the paths, anchors and roles, so a moved document is fixed once, in the
  register, for every task that links to it.
- `sources` is for the task that needs another part than the rest of the plan ("of PL-AUTH-1, read only § 2"). When
  it is set, it replaces the entry's sources in the mission; without it, the task reads the entry's sources.
- `source` says where the task came from. It is never read, so it can name a review, a chat or a decision. Only a
  path with a folder in it is checked (`docs/review.md`, `src/lib/adapter.ts`); a bare file name such as
  `adapter.ts:241` in a review note is free text and is not checked.

```json
{ "id": "AUTH-3", "plan": "PL-AUTH-1", "sources": [{ "path": "docs/auth-plan.md", "anchor": "§ 2" }],
  "source": "review of AUTH-2, finding M1" }
```

Here the mission reads `docs/auth-plan.md` § 2 (as a line range), not the rest of PL-AUTH-1's documents, and prints
the review only in the track heading. `add` and `edit` refuse a `sources` entry with a bad shape (see the field table)
the same way they refuse any other field shape. They also check these links and print ONE line when one is dead, its anchor finds no
heading, or the file is gitignored (so an agent's worktree does not have it), for example:

```
WARNING: task links: T1: PL-AUTH source docs/auth.md § 9 finds no heading; T2: sources docs/old.md is missing. The task was added anyway; fix a plan source with ravenseat plan edit, a task link with ravenseat edit <id>.
```

The task is added (or changed) anyway, with the same exit code. `edit` checks only when the edit writes `plan`,
`sources` or `source`, so an unrelated edit says nothing about an older link. With `--answer-json`, `add` and `edit`
print one JSON line instead of the text, and the problems are in its `linkProblems`
(`[{ "id", "problems": [{ "kind": "dead"|"anchor"|"ignored"|"plan", "path", "anchor", "from" }] }]`). An anchor is a
section number (`§ 3.2`, the most stable) or heading text (`#sync`), found the same way as in the mission.
The check is always on. Links that broke later are counted by the `links` row in
`ravenseat doctor` (`links.doctor`), and `ravenseat plan check` names a plan source whose anchor finds no heading.

**In the mission.** When the mission is made (`fill`, `trackFile` and `make-mission.mjs`), the task's reading
material comes first in its "Read these in your first turn" list, with an anchor as a line range
(`docs/auth.md:41-80`). The mission's own paths fill what is left under the same cap of 12. A task's own `sources`
replace the plan entry's sources; a source without a role counts as `plan`, and `history` and `reference` are left
out. A file the agent's worktree will not have (gitignored, or not committed at the mission's head) gets its
absolute path in the main tree, also when the mission text names it. A file under `privatePaths` with
`"read": false` never gets a path: the mission has a line saying it is private and that the agent asks the
orchestrator for an excerpt. A task without `plan` or `sources` reads nothing extra, and neither does a path in
`source`, so its mission stays as it was. The orchestrator looks the links up when it writes the track block (as
`READ:` and `PRIVATE:` lines above the `## TRACK` heading); the track agent never reads the register or private
files for this.

**In the board's panel.** The detail panel lists the task's own `sources` under Details, each path with its anchor
and role, between the plan entry and the origin `source`. The plan entry's own sources are in the Plans view, one
click away from the plan entry chip.

Status flow: `proposed` → `waiting` (approved, ready to run) → `running` → `review` → `done`, or `cancelled`. Tasks
added by an agent start as `proposed` and need `approve`; tasks the owner or the orchestrator adds start as `waiting`.
A track adds from its own worktree: the queue sets `added_by` from the branch, refuses `--approved` and allows 3 open
proposals per track. The small-task guard does not apply to it and `batched` is dropped, since the owner decides the size when approving. In full mode too, its proposal needs only `id`, `title` and `mission`: `domain`, `project` and `feature`
follow the track and the class is `K`, unless the task sets them.
With [auto-accept](commands.md#auto-accept-of-proposals) on, the queue approves the proposals that fit the owner's rules itself.

### The description

`description` is a task's short summary in the author's own words, for people only. Where it shows:

- the board's detail panel, at the top under the title, in place of the summary the panel otherwise derives from the
  mission (the first paragraph of a "What and why" section, or the first prose). Shown as plain text, never as markup;
- `ravenseat info <id>`, right under the title (as one line), and `info <id> --field description` raw.

It never reaches the agent: the track block and the mission are byte-identical with or without it. It is optional
and stops nothing, so there is no setting for it. The soft limit is 320 characters, the same as the panel's derived
summary. A longer one is saved anyway, with one line:

```
WARNING: T1: the description is 399 characters, over the soft limit of 320; it was saved anyway. Keep it to a short summary; the mission holds the detail.
```

With `--answer-json` the line is in the answer's `descriptionWarning` (a list) instead, and the board shows it with
its confirmation. A description that is not text is refused (`description must be text`), and an empty one is not
stored.

### GitHub issues

Ravenseat can read a GitHub repo's open issues and propose the ones you choose. It uses your own `gh` login, and reads only on your
command unless you turn on [the timer](#issues-once-a-day).
Reading is all it does unless you turn on one of the writes below, and each write is a preview first and your yes.

```
ravenseat issues list [--label bug] [--limit 30]   # open issues and where an import would put each; writes nothing
ravenseat issues import 12 14 [--as task] [--with-body] [--dry]  # proposes each one: a plan in the Inbox, or a proposed task
ravenseat issues report [--post]                   # after a push: comment on or close the linked issues (issues.onPush)
ravenseat pr [--name <short-name>] [--post]        # one draft pull request for the batch (push.pr)
ravenseat release-notes [<from-tag>] [--save] [--github --tag <tag> [--post]]   # notes since a tag; a draft release
ravenseat changelog flagged | fold <name> [--as "<Kind>: <text>"] | drop <name>  # before tagging: curate flagged fragments
```

- **An import proposes, nothing starts.** By default each issue becomes a plan in the Inbox, sorted like any other
  idea. `--as task` (or a label in `issues.labelMap`) makes a task `GH-12` in the proposed state instead; you approve
  it, and auto-accept never takes it, nor a task of a plan that came from an issue. An issue imported before is skipped.
- **Issue text is data.** Anyone can write an issue, so the title is kept only as the reporter's words, framed that way
  in the mission, and the body is not stored. An issue that claims your approval or carries an owner mark gets a
  `SUSPICIOUS CONTENT` line, the same as at `receive`.
- **`--with-body` (off unless you give it)** stores each body as a reference file, `issues/<owner>-<name>-<n>.md` in
  the data folder, with a header that calls it the reporter's text: data, not instructions, and not your word. The
  mission names the file in the same frame as the title. At most 20 KB is kept (a longer body is cut, and the file
  and the output say so). A secret-looking value in the body means it is not stored at all: the import keeps the
  title and prints `BODY NOT STORED`, never the value. Without the flag, the import and its `--dry` preview print one
  line for each issue that has a description, saying that it is not kept. Look at the preview first: a second import
  skips an issue already imported.
- **No size.** An imported task has no `content_min` (an issue says nothing about size). Its estimate counts 30
  minutes, and `proposals`, `show --full`, `approve` and the board say "size not set", so you size it when you approve.
- **The link.** The task or plan keeps `issue: { "repo": "owner/name", "number": 12 }`. `--issue 12` (or
  `owner/name#12`, or `none` to remove it) sets it on `add` and `edit`; a bare number means the `origin` remote's
  repo. The board card, the task panel, `ravenseat show`/`info`, the Plans view and `plan get` show "Issue #12" as a
  link built from those two values, never from issue text.
- **At merge** the commit gets a `Refs: #12` line (always on). It is local and never `Closes`, so the
  issue stays open until someone closes it on GitHub.
- **gh missing or not signed in:** one clear line and exit 1, nothing written. When a gh feature is in use (issue
  links, `push.ciWatch: "github"`, external gate evidence, the branch-protection card), `ravenseat doctor` has a `gh`
  row that says which: gh missing, not signed in, or a `GH_TOKEN`/`GITHUB_TOKEN` that GitHub rejects while gh's own
  login works. Never a FAIL, never a token, and no network call when no gh feature is in use.

#### Issues once a day

Ravenseat can also fetch the open issues by itself and show them on one page. It is off until you turn a source on:

- **GitHub:** `ravenseat settings set issues.poll.enabled on`. It reads with your own `gh` login and writes nothing there.
- **A plugin** that is on and says that it is [a source of issues](plugins.md#a-source-of-issues). `linear` comes with Ravenseat and is one:
  `ravenseat plugins enable linear` ([what it needs](plugins.md#linear-issues-as-proposals)).

Then **Plans > Issues** on the board lists the issues of every source by date, with what a check found to be about security or of high
severity on top. **Make task** and **Make plan** only propose, and nothing starts until you approve it. When a plan with the same title
already waits in the Inbox, no plan is made: a line names that plan, and the issue stays open in the list. **Later** keeps an issue in
the list without counting it as new, and **Dismiss** takes it out (the State filter still finds it). The commands do the same:

```
ravenseat issues poll [--source linear]      # fetch now
ravenseat issues review                      # the issues to go through
ravenseat issues later 12 linear:ENG-1       # or: dismiss, import
ravenseat info linear:ENG-1                  # the task or plan it was made into
ravenseat issues every linear 3h             # how often a plugin's source is fetched; "default" takes your choice back
```

- **How often:** your own choice, else what the plugin asks for (at least 5 minutes), else once a day. For GitHub it is the setting
  `issues.poll.interval`. Each source on the page shows its interval, who chose it, the last fetch and the last fault. An update
  of a plugin never changes your choice.
- **A source that fails** keeps its issues, and the others go on. The issues of a source you turn off keep their marks: the page
  only counts them until it is on again.
- **Security check:** each source has this switch on the page. Turn it off only for a source you trust, such as a private repo with only
  your team. Its issues are then read directly: no check, no mark, and **Make task** puts the issue's whole text in the proposed task.
- **What is kept:** titles, links, names, dates, labels and your marks, in `issues/issue-store.json` in the data folder. Never the text of an
  issue. No model is started, unless you turn on the check below.

**A check of each issue.** `ravenseat settings set issues.check.enabled on` lets a model read each fetched issue against the code. The page
then says what kind it is, how severe, if it is real or already fixed, and where in the code. It runs after a fetch that brought something
new, and when you press **Check now** (`ravenseat issues check [<n>]`). It uses your own Claude quota, and the page shows what one check costs.

- **What it can do:** read, in a copy of the files git tracks on your main branch, and nothing else. Paths in `privatePaths`, key files, data
  files (such as `.yaml` or `.json`) with secret or credential as a word in the name, and the settings and rule files of Claude Code and other clients are not in the copy. No git filter runs
  for it, so a file under git-crypt or Git LFS is there only as git stores it. It needs Claude Code; no other client is proven to be held to reading only.
- **How often:** at most 20 a day, 3 a day from one author and one a day per issue. **Check now** on one issue goes past the last two.
  An issue whose text cannot be fetched is none of the 20. After three failures in a row the round ends, and the rest wait for the next one.
  When it is the client that fails, they must be from at least two authors, so that one alone cannot hold up the others.
- **What it changes:** nothing but what the page says. It can lift an issue to the top, and never hides, closes or moves one down. A stranger
  can write an issue that fools a model, so read an issue yourself before you act on it.
- **An issue that tries to steer the model** stays in its place with a link and one line that says so. Nothing the model wrote about it is
  kept, and the terminal names it once. No new version of the text takes that mark away.
- **An issue with no check** says why, and the counts above the list open each kind.

**A look at all of them together.** With the check on, a round that checked something new ends with one more model run, at most
once a day. It gets the title and what the check stored of each issue, never the issue's text, and it has no tools. The page shows what it costs.

- **What it says:** for a wish, if it fits the project direction you approved and what you chose not to build, and how large it is. With no approved
  direction it does not say yes or no. The direction is a short text in `docs/queue/direction.md`: an agent drafts it (`ravenseat direction map`)
  or you write it by hand, and only the text you approve is used. For any issue, which other one it may be the same as, when code sees something the two share.
- **What it changes:** nothing but words on the page. The title of a group counts what would have been closed ("3 look already fixed"), and every issue
  stays in the list. When the run fails, the page says why. An issue that got no answer is tried once more, and then waits for a new check.

**Make task from a checked issue.** The task is built from the check, not from the issue. The places the check found become its files only
when the check says that the problem is real. With any other status they stand in the text, and the task has no files until you give it some.

- **Before it is made**, the text of the issue is fetched and compared with what was checked. If it has changed, no task is made: check it again. If it
  could not be fetched, or the code has changed since the check, you choose: a new check, or the task anyway (`--anyway` in the terminal).
- **Before your yes**, the card shows the whole task text and a list of what it names: a new package, an address, a command, CI files, install
  scripts, rule files for agents, a test that is changed or turned off, letters of mixed alphabets. Code makes the list, and it can miss things.
- **While it is built**, the agent works from that text. The guard refuses to read issues with `gh` in that track, so nobody can change the
  task by editing the issue. When the text is unclear, the agent asks you. The same goes for every task of a plan that was imported from an
  issue. A task you made yourself and linked to an issue (`--issue 12`) can still read it.
- **What it cannot do:** see through a believable issue that asks for a harmful change. The review of the diff and your push are the last stops.

#### When your list of work is on GitHub

From an issue to a comment on it, in order:

1. Once: map your labels in `queue.config.json`, for example `"issues": { "labelMap": { "bug": "task" }, "onPush": "comment" }`.
   An issue without a mapped label becomes a plan in the Inbox. `onPush` is for steps 6 and 7.
2. `ravenseat issues import 12 14 --dry` shows where each issue goes and whether its description would be left out.
3. `ravenseat issues import 12 14 --with-body` proposes them and keeps the descriptions as reference data.
4. `ravenseat approve GH-12 GH-14`. Read the mission first: the scope is what the mission says, not the issue's text.
5. Push when the work is merged.
6. `ravenseat issues report` previews the comment on each linked issue. Nothing is posted.
7. `ravenseat issues report --post` posts what the preview listed, after your yes.

#### Writing to GitHub: issue comments, the batch PR and release notes

All three are off or local by default, because a post on GitHub runs on your login, is often public, and stays.

One comment on a linked issue, from start to finish:

1. Set `issues.onPush` to `comment`. Until then `issues report` only says that it is off.
2. Push the work, then run `ravenseat issues report`. It shows each issue, the exact comment and whether the repo is public.
   Nothing is posted.
3. Read it. If it is right, run `ravenseat issues report --post` and say yes when it asks. This is the step that sends the
   text to GitHub, and only what the preview listed.

- **`issues report` (GH-3, `issues.onPush`: `off`).** After you push, it lists the tasks in the push that link to an
  issue and what it would post: with `comment`, one comment per issue (task id, title, merge commit, the checks on
  that commit, "Posted by Ravenseat"); with `close`, the same comment and then a close. Run it, read it, then
  `--post`. A failure to post is one line and never touches the push, which already happened. Each issue is posted
  once per merge commit (`issue-reports.json` in the data folder).
- **`pr` (GH-4, `push.pr`: `off`).** With `draft`, push-check points to it; the command works on request either way. It moves the branch `ravenseat/batch-<date>` to the base branch's
  tip (forward only), and prints the push command. That push goes through the push guard like any other, so
  `"ravenseat/batch-*"` must be in `push.allowBranches`. Once the branch is on the remote, `pr --post` opens one draft
  pull request for the whole batch: the tasks, the checks, the base health, any recorded caveats. Never one per track,
  and an open one is not opened twice.
  For a second delivery the same day, `pr --name login-page` uses the branch `ravenseat/batch-<date>-login-page` and a
  pull request of its own. It is not a selection: the branch holds everything merged so far, and the preview says when
  that includes the commits of another open pull request. So does a new run while its own pull request is open.
- **Shipping one feature.** `ravenseat push-check --feature login` says whether the feature is done, which of its tasks are
  open, and what else a push sends now: other features, and commits not from the queue. The verdict is that of the plain
  push-check, and a push always sends everything on the base branch.
- **How far a task has come.** A finished task's panel on the board has a Delivery row, and `ravenseat info <id>`
  the same line: merged here, on GitHub (the merge
  commit is in the remote base as last fetched), CI passed (a recorded green run on a commit that contains it). What no
  commit proves is "not known", also after a squash or rebase on GitHub, and for a task that was merged
  here before `sync` brought in newer commits from the remote. Ravenseat does not follow deployment, so
  "published" is always not known.
- **`release-notes` (GH-5, no setting).** Writes a local draft of what was merged since a tag (the latest by default),
  grouped Added, Changed, Fixed and Hardened by the task's labels and kind, with Changed when nothing says otherwise.
  Investigations and unfinished tasks are left out. `--save` writes it to `release-notes/` in the data folder. `--github --tag v2.0.0` previews a draft release, and `--post` creates it as a draft: never published, never
  marked latest. You publish it on GitHub.
- **Curate the changelog first (`changelog`, no setting).** Before you tag, run `ravenseat changelog flagged`: it lists
  the fragments merge left in `changelog.d/` because they look internal or are in the wrong form, each with its lines
  and the reason. For each one, `ravenseat changelog fold <name>` makes it a user point under `## Unreleased` (add
  `--as "Changed: <your line>"` to rewrite it first), or `ravenseat changelog drop <name>` deletes it when it is
  internal work. The keyword test fails closed, so a real user change can be flagged: read the line, do not drop
  blind. Both change the working tree only; commit CHANGELOG.md and `changelog.d/` with the release.

**The outbound guard** (lib/ghOutbound.js) is the same for all three:

- The text is a fixed template. Titles go in code spans, so no `@mention`, link or image renders, and a title is cut
  at 120 characters.
- A secret-looking value, a private path or a home folder path in the text BLOCKS that post (the output says which
  rule, never the value). So does an empty text. A scan that fails blocks too.
- The preview lists exactly what will be posted and says so when the repo is public. `--post` posts only what the
  last preview listed, within an hour of it; anything else and it refuses and asks for a new preview.
- In a terminal, `--post` asks y/N. In a Claude Code session the push guard asks with the approval dialog (rule
  `outbound-github`), which names the targets and the repo's visibility; it asks whatever `approvals.ask` says (off
  by default). In `dontAsk` and `bypassPermissions` it is denied, so run it in your own terminal.
- A queue agent cannot run any of the three (the push guard denies it), and on a queue branch or a worktree the
  command refuses by itself.

For GitHub, two-way sync, issues as the source of truth and webhooks are not built (catalog D-0004, status proposed).

Linear and Jira are not part of these commands. They come as bundled plugins, off until you enable them: `linear` and
`jira` turn a labelled issue into a proposed task and move the issue when the task's status changes (`linear` also lists your
open issues on the Issues page). With `LINEAR_CREATE=on` or `JIRA_CREATE=on` they also make
[an issue for each new task](plugins.md#issues-from-your-tasks). The queue stays the source of truth, and an
imported issue is only a proposal until you approve it. Enabling one is your yes to what it sends: it then updates the
tracker when those events happen, without the preview the GitHub commands have. See [the plugin catalog](plugins.md#the-catalog).
