# Headless and server use

Ravenseat is built for a Claude Code session you have open. This page is for the other case: you want the queue to
move on a schedule, on your own server, or with tracks started by a program you control. All the pieces below are off
by default. Each one is an argv-only command or a config field in `queue.config.json`, and none of them weakens the
safety boundary: `receive`, the gates and `merge` check every delivery, whoever produced it.

Read [Check your provider's terms first](#check-your-providers-terms-first) before you set any of this up.

**One command is one round.** `ravenseat run --once` does what it can now and exits. Nothing here keeps the queue going by itself:
your scheduler starts the next round, your launcher starts the agents, and you answer the questions.

- [Try one round without starting anything](#try-one-round-without-starting-anything)
- [Who does what](#who-does-what)
- [What each piece needs, sends and changes](#what-each-piece-needs-sends-and-changes)
- [Check your provider's terms first](#check-your-providers-terms-first)
- [Argv-only commands](#argv-only-commands)
- [Start tracks with your own program: tracks.launch](#start-tracks-with-your-own-program-trackslaunch)
- [One tick from a scheduler: run --once](#one-tick-from-a-scheduler-run---once)
- [Merging unattended: --auto-merge](#merging-unattended---auto-merge)
- [Commands at merge steps: merge.hooks](#commands-at-merge-steps-mergehooks)
- [Hold a merge on a question: merge_waiting_on](#hold-a-merge-on-a-question-merge_waiting_on)
- [Model and effort per task or class](#model-and-effort-per-task-or-class)
- [Send events to another system: events.onEventCommand](#send-events-to-another-system-eventsoneventcommand)
- [Ask an outside source for capacity: capacity.providerCommand](#ask-an-outside-source-for-capacity-capacityprovidercommand)
- [Usage limits: usageLimit.pause and usageLimit.scope](#usage-limits-usagelimitpause-and-usagelimitscope)
- [Scheduler recipes](#scheduler-recipes)

## Try one round without starting anything

In the project folder:

```text
ravenseat run --once --dry-run --json
```

It receives, merges and starts nothing. It holds the tick lock while it runs and writes one `runTick` row to the time log,
which also goes to your event command if you have set one. Read the answer like this:

| In the answer | Meaning |
|---|---|
| `received` | the finished deliveries that a real round would receive |
| `merged` | empty, unless you add `--auto-merge`: then the tasks a real round would try to merge |
| `filled` | always 0 in a dry run. It does not say what would start: `ravenseat next` does |
| `waiting_on_owner` | the questions and proposals that wait for you |
| `exit_code` | what your scheduler would see, see [the table](#one-tick-from-a-scheduler-run---once) |

Exit 18 means that an orchestrator session was active in the last 30 minutes. The round then did nothing: try again later.

With the Claude Code plugin alone, `ravenseat` is on PATH only inside Claude Code. After `node scripts/install.mjs --user` it is on your
own PATH too, so a new terminal finds it. The `terminal` row of `ravenseat doctor` shows the full line for your own terminal and
for a scheduler.

## Who does what

| Step | Who | Can it use the model? |
|---|---|---|
| start the next round | your scheduler. Without one, nothing happens after the first round | no |
| receive a delivery and run the gates | the round | not by itself. Your own gate commands and hooks do what you wrote in them |
| merge | the round, only with [`--auto-merge`](#merging-unattended---auto-merge); else you, with `ravenseat merge <id>` | not by itself |
| pick tasks for the free slots | the round | no |
| start the agent for a task | [your launcher](#start-tracks-with-your-own-program-trackslaunch) | **yes: this is where the cost is** |
| answer a question, accept a proposal | you, on the board or with `ravenseat decide`. The round exits 14 when only that is left | no |
| push | not the round itself. With `push.mode` `per-merge`, each merge also starts a push in the background | no |

**A round without a launcher starts no agent.** It still marks tasks as running and prints the lines an orchestrator session would start
them from, and in a scheduled round nobody reads those. The same goes for `--no-launch`. So set `tracks.launch` before you schedule rounds, or
run them only while the queue is drained, to receive what is finished.

**Stop new starts** with `ravenseat pause --drain`: later rounds still receive, and running agents go on. `ravenseat resume` without an id
lifts it. To end it all, also turn off the timer in your scheduler: Ravenseat did not make it and does not remove it.

## What each piece needs, sends and changes

All are off until you set them, and each is turned off by setting its field back to `null` in `queue.config.json`. That stops the next call, not
one that already runs. Ravenseat's tests cover its own side of each piece, with small test programs. Your program, and the service behind it, are
yours to test. After a change, `ravenseat doctor` names a command that is not a valid list.

| Piece | Needs | What your program gets, and can change | First check |
|---|---|---|---|
| [`tracks.launch`](#start-tracks-with-your-own-program-trackslaunch) | a program that starts an agent and exits within the time limit | the launch file: task, model, worktree and the path of the mission. The agent it starts sends code to its own provider and commits on the task's branch, without Claude Code's agent guards | set it, then `ravenseat start <id>` on one small task, and look for the `LAUNCHED` line |
| [`run --once`](#one-tick-from-a-scheduler-run---once) | a scheduler on a machine that is on | receives, fills and, when asked, merges on this machine. Turned off in the scheduler | the dry run above |
| [`merge.hooks`](#commands-at-merge-steps-mergehooks) | a program per step | the task's id, the commits and a JSON payload. It can hold a merge, never pass a gate | the next merge of a small task |
| [`events.onEventCommand`](#send-events-to-another-system-eventsoneventcommand) | a program that reads lines on stdin | rows from the time log. They can hold task ids and reasons, so think before you send them on. Its answer changes nothing | a `filter` with `runTick` and the dry run above, which writes one such row |
| [`capacity.providerCommand`](#ask-an-outside-source-for-capacity-capacityprovidercommand) | a program that prints one JSON object | the client's name and the running tracks. It can only lower the number of starts | let it answer with a `note` and run `ravenseat fill` (it can start tasks): the note is on the line `Capacity provider: ...` |

## Check your provider's terms first

Running agents unattended, on a server, across several accounts or with automated sign-in can break the terms of
service of Claude Code or of another client's provider. What is allowed depends on your plan and your provider, and it
can change. Read and follow the terms that apply to you before you run anything on a schedule. For Anthropic, start
with:

- [Consumer Terms](https://www.anthropic.com/legal/consumer-terms) (Free, Pro and Max plans)
- [Commercial Terms](https://www.anthropic.com/legal/commercial-terms) (Team, Enterprise and API use)
- [Usage Policy](https://www.anthropic.com/legal/aup)
- [Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)

For another client or model provider, read its own terms. This page is not legal advice, and it makes no claim about
what any provider allows. Ravenseat does not check your plan or your terms for you. `ravenseat doctor` shows an
`external-terms` warning while `tracks.launch` or `capacity.providerCommand` is set; setting
`capacity.acknowledgeMultiAccountTerms: true` only turns that warning into an info line, it checks nothing.

The examples on this page show uses such as these:

- one team's own accounts under a commercial or API plan, each person or service on its own seat or key;
- a nightly, CI-style run on your own server;
- a local model or another client started through `tracks.launch`;
- several clients that you are each entitled to use.

Never use these seams to share an account, to rotate accounts to get around a usage limit, or to hide automated use.
Ravenseat respects each limit it sees, and the account scope below exists so that each account's own limit is
respected, not to spread work past it.

## Argv-only commands

Every outside command (`tracks.launch`, `merge.hooks.*`, `events.onEventCommand`, `capacity.providerCommand`) is a
JSON list of strings: the program, then its arguments. There is no shell string, no `|`, no `&&` and no variable
expansion. Each command gets a short allowlisted environment (system basics and plain tool names such as `CI` and `JAVA_HOME`, no tokens and no
Ravenseat guard variables) plus the `RAVENSEAT_*` variables named below, and each has a timeout after which it is killed.

On Windows the program must be an executable (`node`, `git`, a `.exe`). `npm` and `.cmd` or `.bat` files do not start
without a shell, so call `node` with your script.

```json
"tracks": { "launch": ["node", "tools/launch-track.mjs"] }
```

`ravenseat doctor` reports a command that is not a valid list.

## Start tracks with your own program: tracks.launch

With `tracks.launch` set, `fill`, `start`, `resume` and cloud sends hand each track to your program instead of a
Claude Code agent. Your program can start any client: a Claude Code session under your team's plan, another client, or
a local model.

```json
"tracks": {
  "launch": ["node", "tools/launch-track.mjs"],
  "launchTimeoutSec": 60,
  "launchEnvPass": ["MY_LOCAL_MODEL_URL"],
  "launchRoles": ["track"],
  "launchPrepareWorktree": true
}
```

| Field | Default | Meaning |
|---|---|---|
| `tracks.launch` | `null` | The launcher, argv-only. `null` turns it off |
| `tracks.launchTimeoutSec` | `60` | 1 to 300 seconds for the launcher to start the track and exit |
| `tracks.launchEnvPass` | `[]` | Extra environment variable names passed through (tokens are still stripped) |
| `tracks.launchRoles` | `["track"]` | Which roles go through the launcher: `track`, `reviewer`, `triage` |
| `tracks.launchPrepareWorktree` | `true` | Ravenseat creates the track's worktree and branch before the launch; `false` leaves it to your launcher |

**The launcher that comes with Ravenseat.** `scripts/orchestrator/client-runner.mjs` in the plugin folder starts Claude Code
in the task's worktree, in the background. Ravenseat uses it by itself when Claude Code builds and another client is the
orchestrator, and `ravenseat wait` then says when a builder has ended. With `autonomy.transitions` on `safe` or `full`, a
builder that ends done, or with a partial report, is also received by itself, as in Claude Code. The exception is a client that cannot commit: the
launcher then commits the work after the report, so you run `ravenseat receive` for it. The last line of
`run-events-<attempt>.jsonl`, next to the report, says whether the receive step was started and, if not, why; what a
started step decided is in `runs/stop-receive-<task id>-<time>.log` in the queue's data folder. The builder and that receive run your
gates with the short environment above, so a variable of your own that a gate needs goes in `tracks.launchEnvPass`. To use it as `tracks.launch`, name `node` and the
absolute path of the file. It refuses a project Ravenseat is copied into, and a worktree whose client settings are not as in
the main checkout or on the base branch.

**An orchestrator that cannot leave a run behind.** Antigravity ends everything a command started when that command ends. When
it leads the queue, `fill`, `start`, `resume`, `receive` and `triage` start no builder or reviewer themselves. They prepare each
run and print one command for it: `ravenseat start <id> --run <attempt>` for a builder, `--run <reviewer>` for a reviewer and
`--run triage --scratchpad "<folder>"` for a triage helper. Start them all in the same turn as background commands. Each stays
until its run has ended, and its end wakes the orchestrator, which then runs `ravenseat pulse-check`. The run is the usual one,
with the same files beside its report; only the automatic receive step is left out, since it would end with the command. Stopping
the command stops the run, and `ravenseat resume` goes on. The same command run again starts nothing and says so. A builder whose
command was never started is named by `ravenseat pulse-check` as `NO AGENT`. When a command ended before it had started its
builder, `resume` (a round) or `fill --ids <id>` (a first start) gives a new attempt once a minute has passed. A launcher of your
own is started as always. You can run a printed command by hand in a terminal, whichever client the run is for. With
`push.mode` `per-merge` the push runs inside the merge command, and a push that is still due is a `PUSH` line with its command in
`pulse-check`. The merge prints the start lines of the tracks it filled before that push. A client that shows a command's output
only at its end gets them when the push is over: usually soon, but a push first waits up to 10 minutes for another one, and longer
when a gate must run again after new commits on the remote. A review by another client is an `XREVIEW RUN` line with its command.
`push-check` does not wait for that review. One that started by itself is dropped when you turn its start off, or take the client
out of the settings, before the command is run.

**The launch file.** Before each launch Ravenseat writes `launch-<track id>.json` (schema `ravenseat.launch.v1`) in the
scratchpad folder and passes its path in `RAVENSEAT_LAUNCH_FILE`. It holds `mode` (`local` or `cloud`), `role`,
`reason`, `task_id`, `track_id`, `attempt_id`, `client`, `class`, `model`, `effort`, `branch`, `base_branch`,
`base_sha`, `root`, `worktree`, `prompt_file`, `report_file`, `scratchpad`, `paused_accounts` and `delivery` (`code`,
`report` or `code-and-report`: a task that hands in a report only can be done without a commit). `scratchpad` is the
root of the tracks' work folders and `work_folder` this track's own one, the only folder outside the worktree it has to
write in; `prompt_file` can be in another folder, which the track only reads. A Codex or
Antigravity task also gets `output_file` (`client-output-<attempt>.jsonl` next to the report): the launcher writes the
client's event stream there (`codex exec --json`, `agy --output-format stream-json`). At `receive` Ravenseat reads it:
a tool refused while the run went on (a soft denial) or the run's own failure makes the delivery PARTIAL with a line,
and the token use it gives is kept on the attempt. No file there: nothing is said.

**The environment.** The same values come as scalar variables: `RAVENSEAT_TASK_ID`, `RAVENSEAT_PROMPT_FILE`,
`RAVENSEAT_CLASS`, `RAVENSEAT_WORKTREE`, `RAVENSEAT_BRANCH`, `RAVENSEAT_MODEL`, `RAVENSEAT_EFFORT`,
`RAVENSEAT_REPORT_FILE`, `RAVENSEAT_OUTPUT_FILE` (empty when the task has no `output_file`), `RAVENSEAT_ROLE`,
`RAVENSEAT_LAUNCH_MODE` (`local` or `cloud`) and `RAVENSEAT_LAUNCH_FILE`.

**The contract.** The launcher starts the track in the background and exits `0` within the timeout. It may print one
JSON line on stdout (the last line that starts with `{` counts):

```json
{"pid": 41230, "sessionId": "abc123", "sessionUrl": "https://example.org/s/abc123", "account": "team-ci", "note": "local run"}
```

| Key | Use |
|---|---|
| `pid` | The process that runs the track, kept on the attempt and shown on the `LAUNCHED` line |
| `sessionId`, `external_id` | Your id for the run (`external_id` wins when both are set), kept on the attempt and shown on the `LAUNCHED` line |
| `sessionUrl` | A link shown on the `LAUNCHED` line |
| `heartbeat_file` | A file your track touches while it works, kept on the attempt |
| `note` | A short note (200 characters at most) |
| `account` | The account the track runs on, for `usageLimit.scope: "account"` (1 to 64 letters, digits and `. _ @ : -`) |

**Rollback on failure.** A non-zero exit, a timeout, a failure to start or a failed worktree preparation prints
`LAUNCH FAILED <id>: <reason>`. The task goes back to `waiting`, and its attempt is closed as `launch-failed`, so no
task is left running with nothing behind it.

**The track still delivers the usual way.** Your agent works in `RAVENSEAT_WORKTREE`, commits on `RAVENSEAT_BRANCH`,
follows the mission in `RAVENSEAT_PROMPT_FILE` and writes its report to `RAVENSEAT_REPORT_FILE`. Then `receive`, the
gates and `merge` check it like any other track.

A minimal launcher sketch. It is a skeleton: `my-agent` and its `--prompt-file` stand for the client you use, so it does not run as it is:

```js
// tools/launch-track.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const job = JSON.parse(fs.readFileSync(process.env.RAVENSEAT_LAUNCH_FILE, 'utf8'));
const child = spawn('my-agent', ['--prompt-file', job.prompt_file], {
  cwd: job.worktree,
  detached: true,
  stdio: 'ignore',
});
child.unref();
console.log(JSON.stringify({ pid: child.pid, account: 'team-ci' }));
```

Launched tracks run outside Claude Code's agent guards, which know an agent by its type in a Claude Code session.
That is why an unattended tick does not merge while `tracks.launch` is on, nor a task a launcher started (see [--auto-merge](#merging-unattended---auto-merge)).

## One tick from a scheduler: run --once

`ravenseat run --once` runs one bounded round and exits: receive finished deliveries, merge if asked, fill
free slots (through `tracks.launch` when it is set). An outside scheduler calls it every few minutes.

```text
ravenseat run --once [--auto-merge] [--dry-run] [--no-launch] [--live-min <min>] [--scratchpad <dir>] [--json]
```

- `--live-min <min>` (default 30): the tick refuses to run while an orchestrator session pulsed within the last
  `<min>` minutes, so a scheduled tick never works the queue beside a live orchestrator (exit 18, nothing done).
- `--dry-run` lists what it would receive and merge, and starts nothing.
- `--no-launch` fills without calling `tracks.launch`.
- `--scratchpad` sets the folder for launch files and reports. Without it (and without `QUEUE_SCRATCHPAD`) each task keeps
  its saved folder, else it gets the queue's default folder.
- `--json` prints a `ravenseat.runOnce.v1` summary: `received`, `merged`, `filled`, `errors`, `controlChanged`,
  `waiting_on_owner` and `exit_code`.

It never passes `--force`, `--allow-partial` or `--by owner`. A tick lock (`.lockRunOnce` in the data folder) makes a
second tick that starts while one runs stop with exit 1, so a slow tick and the next timer never overlap. Every step
has its own timeout. If a control file changed outside git while a track ran, the tick merges and fills nothing and
exits 14, so you look first. On a drained queue (`ravenseat pause --drain`) the tick still receives (and merges with
`--auto-merge`), but fills nothing: it prints the drain line, and a stopped queue stays stopped.

| Exit | Meaning | What the scheduler does |
|---|---|---|
| `0` | Work is left (running, in review or waiting) | Run again at the next interval |
| `3` | Idle: nothing active and nothing waiting on you | Nothing to do; the timer can keep running cheaply |
| `14` | Waiting on the owner (questions, a merge hold, changed control files) | Tell a person, for example through your event sink |
| `18` | Another orchestrator is active (it pulsed within `--live-min` minutes); the tick did nothing | Nothing; the next tick tries again |
| `1` | Error, or another tick holds the lock | Log it; the next tick tries again |

Each tick costs no tokens by itself. Tokens are used by the tracks it starts, so the same budget and slot limits apply
as in a session.

Lines for cron, systemd and Windows Task Scheduler are in [Scheduler recipes](#scheduler-recipes) at the end.

## Merging unattended: --auto-merge

`ravenseat run --once --auto-merge` merges tasks that are ready, with the night-run rules: no `--force`, no
`--allow-partial`, no `--by owner`. A merge that stops (red gate, conflict, hold) stays for you.

It is refused while `tracks.launch` is on, or while a plugin is picked to start tracks
([`pluginDecides.launch`](queue/plugins.md#model-effort-reviewers-and-the-launcher)), also one that is off, paused or gone:

```text
STOP: ravenseat run --once --auto-merge is refused while tracks.launch is on: launched tracks run without the agent guards.
```

The reason: a launched track runs outside Claude Code's agent guards, so nothing stops it from editing the main tree's
control files. Run `ravenseat run --once` without `--auto-merge`, and `ravenseat merge <id>` by hand after a look.

With no launcher on, the tick still skips each task that a launcher started before, or that `clients.<id>.launch` started,
and prints a `HELD` line for it. The other tasks are merged. The same tasks are left out of the merges `pulse-check` starts by
itself (`merge.autoBatch` and `autonomy.transitions`). A launcher that ran and then failed or timed out counts too, and so does
a cloud send through a launcher. `ravenseat merge <id>` by hand is not changed.

`tracks.autoMerge` on (`ravenseat settings set tracks.autoMerge on --i-understand --by owner`, a weakened guard) lets all of
them merge launched tracks like in-chat ones. A `launcher.command` setting (the parked feat/extension-seams branch,
`supervise --auto-merge`) is not covered by the refusal.

## Commands at merge steps: merge.hooks

```json
"merge": {
  "hooks": {
    "preGate": ["node", "tools/license-check.mjs"],
    "postGate": null,
    "postPush": ["node", "tools/notify-deploy.mjs"],
    "timeoutSec": 60
  }
}
```

| Step | When | A hold or failure |
|---|---|---|
| `preGate` | Before the merge commit, on the track's tip | Leaves the base untouched. After the answer, `ravenseat merge <id>` runs again |
| `postGate` | After the gates, before done, on the merge commit | Blocks `push-check` until answered, then `ravenseat merge <id> --resume` |
| `postPush` | After a detected push, in the background | Never blocks anything |

The hook gets `RAVENSEAT_TASK_ID`, `RAVENSEAT_BASE`, `RAVENSEAT_SHA`, `RAVENSEAT_MERGE_RANGE` and
`RAVENSEAT_MERGE_STEP`, and a JSON payload on stdin. `timeoutSec` is 1 to 300 (default 60).

- Exit `0`: the step passes.
- Exit `2`: the merge holds. Ravenseat opens one owner question (`<id>.merge-hold-pre` or `<id>.merge-hold-post`)
  with the hook's stdout as its text (cleaned and capped). It shows in `ravenseat decide` and on the board. Once you
  answer it, that step passes.
- Any other exit, or a timeout: the step fails like a red gate. A hook never bypasses a gate.

## Hold a merge on a question: merge_waiting_on

`merge_waiting_on` lists registered owner question ids. The task starts, builds, runs its gates and is reviewed as
usual, and only `ravenseat merge` waits until every named question is resolved. Use it when the work can go ahead but
the release needs a decision, for example a sign-off from someone else on the team.

```text
ravenseat question REL-1 --text "Ship the new export format this week?" ...
ravenseat edit T42 --json '{"merge_waiting_on":["REL-1"]}'
```

With the choices "Merge it" and "Change it", only a clear yes lets the merge through: the choice "Merge it", its number
or its exact text, or a short "yes" or "as recommended" (also "ja", "som anbefalt") when "Merge it" is the
recommendation. After any other answer, also "Merge it, but ..." or "Merge it" with a note that is more than such a short
yes, the task waits until a fix round (`resume --reason fix`) started after the answer has delivered a new commit, or
until "Merge it" is recorded as the answer. The hold line shows the answer to read and both commands. A question with no
such choices takes any answer.

The question must be registered first. A task held by an open question counts as waiting on the owner, so `run --once`
exits 14 when nothing else can move. An answer that holds is work left, so it exits 0.

## Model and effort per task or class

A task can carry its own `model` (any non-empty id, for example `sonnet`, `opus`, a local model's name) and `effort`
(`low`, `medium`, `high` or `max`). Class defaults go under `models`:

```json
"models": {
  "byClass": { "K": "sonnet", "D": { "model": "opus", "effort": "high" } },
  "effortByClass": { "K": "low" }
}
```

```text
ravenseat edit T42 --json '{"model":"opus","effort":"high"}'
```

The order is: the task's `model`, then `models.byClass[class]`, then the client's default. For effort: the task's
`effort`, then `models.effortByClass[class]`, then `models.byClass[class].effort`, then the class default. A launcher
gets the result in `RAVENSEAT_MODEL` and `RAVENSEAT_EFFORT` and maps it to its own client.

## Send events to another system: events.onEventCommand

```json
"events": {
  "onEventCommand": ["node", "tools/forward-events.mjs"],
  "filter": ["runTick", "mergeHook", "launched", "push"],
  "timeoutSec": 5
}
```

Matching rows from the time log are sent as `ravenseat.event.v1` NDJSON on stdin, one row per line, each with
`schema_v` (now `1`). The command also gets `RAVENSEAT_EVENT_SCHEMA`, `RAVENSEAT_EVENT_COUNT` and
`RAVENSEAT_EVENT_NAME`. It runs in the background, at most 4 at a time, and is killed after `timeoutSec` (1 to 30,
default 5). A failing sink never delays or fails a Ravenseat command. An empty `filter` sends every event.

The row types and their fields are in [events.md](events.md). A `runTick` row records each `run --once` tick with its
counts and exit code, so a sink can alert a person when a tick exits 14.

## Ask an outside source for capacity: capacity.providerCommand

```json
"capacity": {
  "providerCommand": ["node", "tools/capacity.mjs"],
  "providerTimeoutSec": 10
}
```

Before a fill, Ravenseat runs the command with `RAVENSEAT_ROLE=capacity`, `RAVENSEAT_CLIENT` and
`RAVENSEAT_ACTIVE_TRACKS`, and reads one JSON object from its stdout (`ravenseat.capacity.v1`):

```json
{"availableSlots": 2, "maxTotalSlots": 4, "throttleUntil": null, "utilizationPct": 55, "note": "team quota"}
```

- `throttleUntil` (a time in the future) starts nothing until then.
- `availableSlots` caps the new starts.
- `maxTotalSlots` caps the total, counting tracks already running.
- `utilizationPct` and `note` are shown on the capacity line.

It can only lower the number of starts, never raise it above `maxConcurrent` or the load guard. It is fail-open: an
error, bad JSON, a non-zero exit or a timeout (`providerTimeoutSec`, 1 to 30, default 10) is ignored and the fill
goes on as if it were not set, with one `(Capacity provider failed: ...)` line. `fill --over-quota` ignores the cap.
A typical use is a team's own dashboard of its commercial quota.

## Usage limits: usageLimit.pause and usageLimit.scope

When a session of the queue hits its plan's usage limit, new tracks and fix rounds stop with exit 12 until the reset.
Running tracks are left alone, and receive and merge still work. `ravenseat limit usageLimit clear` lifts the pause.
The details are in [queue.md](queue.md).

| Field | Default | Meaning |
|---|---|---|
| `usageLimit.pause` | `true` | Pause new starts at a usage limit. `false` turns the pause off, a weakened guard: tracks then start into a limit and fail |
| `usageLimit.scope` | `"queue"` | `queue`: any limit the queue sees pauses every start. `account`: a limit hit by a launched track pauses only the account its launcher named |

With `usageLimit.scope: "account"` each account's own limit is respected. It is meant for a setup where tracks run on
separate accounts or clients that you are entitled to use, such as a team's seats under a commercial plan, an API key,
or a local model. The launcher names the account in its stdout JSON (`"account": "<id>"`). When a track on that
account hits its limit, Ravenseat lists it in the launch file:

```json
"paused_accounts": [{ "account": "team-ci", "until": "2026-12-09T14:00:00.000Z" }]
```

The launcher then does not start work on that account before `until`. It can start the task later, or on another
client the work may properly run on, such as a local model. A limit of the orchestrator session, or of a track whose
launcher named no account, still pauses the whole queue. Do not use this to share accounts or to move work between
accounts to get past their limits; see [Check your provider's terms first](#check-your-providers-terms-first).

## Scheduler recipes

Each of these starts one round every 10 minutes while the machine is on. Try the [dry run](#try-one-round-without-starting-anything) from the
same user and folder first. Where `ravenseat` is not on PATH, use the full line from the `terminal` row of `ravenseat doctor`; it changes
when the plugin is updated.

A cron line for a nightly window on your own server (Linux or macOS). To stop it, remove the line with `crontab -e`:

```text
*/10 1-6 * * *  cd /srv/myproject && ravenseat run --once --json >> /var/log/ravenseat-tick.log 2>&1
```

A systemd timer. To stop it: `systemctl disable --now ravenseat-tick.timer`:

```ini
# /etc/systemd/system/ravenseat-tick.service
[Unit]
Description=Ravenseat queue tick

[Service]
Type=oneshot
WorkingDirectory=/srv/myproject
ExecStart=/usr/bin/env ravenseat run --once --json
SuccessExitStatus=3 14 18

# /etc/systemd/system/ravenseat-tick.timer
[Unit]
Description=Ravenseat queue tick every 10 minutes

[Timer]
OnCalendar=*:0/10
Persistent=true

[Install]
WantedBy=timers.target
```

Windows Task Scheduler (from a terminal in the project folder; point `/tr` at a small script that runs the command in
the project folder). To stop it: `schtasks /delete /tn "Ravenseat tick"`:

```text
schtasks /create /tn "Ravenseat tick" /sc minute /mo 10 /tr "C:\tools\ravenseat-tick.cmd"
```

```text
:: C:\tools\ravenseat-tick.cmd
cd /d C:\work\myproject
ravenseat run --once --json >> C:\work\ravenseat-tick.log 2>&1
```
