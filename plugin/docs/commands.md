# Commands

What do you want to do? Say it to Claude in your own words, and Claude runs the command. The exact command is here for
when you want to see it, or run it yourself.

| You want to | Say | Command | What happens |
|---|---|---|---|
| Add a task | "Add to the queue: ..." | `ravenseat add` | It is in the queue. It does not start by itself |
| Start, or take over in a new chat | "Start the queue" | `/ravenseat:queue` | You get a report and a question before anything starts |
| See what runs and what is next | "What's in the queue?" | `ravenseat show` | Reads only |
| Look at one task again | "Show me T-002" | `ravenseat info T-002 --history` | Each check run and the merge, oldest first. Reads only |
| Answer what waits on you | "What's waiting on me?" | `/ravenseat:decide` | One decision at a time, with a recommendation |
| Know why a task is not starting | "Why is T-002 waiting?" | `ravenseat explain T-002` | Names what holds it. Reads only |
| Catch up after a break | "What changed while I was away?" | `ravenseat since` | Done, stuck, waiting on you and spend. Reads only |
| Stop new tasks | "Stop starting new tasks. Let the running ones finish." | `ravenseat pause --drain` | Running tasks finish and can still merge. `ravenseat resume` starts new ones again |
| Run fewer at a time | "Run at most two tasks at a time." | `ravenseat limit maxConcurrent 2` | Holds from the next start |
| See what it cost | "What did each task cost?" | `ravenseat cost` | Estimated USD per task and per merged change. Reads only |
| Take a merged task back out | "Undo T-002" | `ravenseat undo T-002` | Shows the plan, asks, then reverts the merge in a new local commit |
| Find out what is wrong | "Run ravenseat doctor" | `ravenseat doctor` | A health check that changes nothing. `ravenseat doctor --fix` is the one that writes: your `.gitignore` first, from the settings |

Two rows here are not shell commands: type `/ravenseat:queue` and `/ravenseat:decide` in the chat.

**Looking for something else?** `ravenseat help` prints the short list, `ravenseat help all` every command, and
`ravenseat help <command>` one command in full. What each command does in detail is in the
[command reference](queue/commands.md#everyday-commands).

**Where it runs.** All scripts share one entry point, `ravenseat`. With the plugin, `ravenseat` is on the PATH of Claude
Code's Bash tool, not of your own terminal. In a vendored install, write `node scripts/orchestrator/ravenseat.mjs` instead
of `ravenseat` (the installer already does this in the files it copies).

## By purpose

[Set up](#set-up) · [Add and run](#add-and-run) · [Look](#look) · [Decide](#decide) · [Checks and guards](#checks-and-guards) ·
[Recover and clean up](#recover-and-clean-up) · [Cost and capacity](#cost-and-capacity) ·
[Privacy and secrets](#privacy-and-secrets) · [GitHub](#github) · [Extend](#extend) · [Skills](#skills)

### Set up

```
ravenseat init --full               # once per project (a bare `ravenseat init` starts in lite mode)
ravenseat mode [lite|full]          # show or switch the mode
ravenseat settings [--advanced] [--all] [--changed] [--json]  # every setting by category, its value and where it is saved
ravenseat settings set <key> <value> # change one; a value that weakens a guard needs --i-understand --by owner
ravenseat update [dismiss [<ver>]]  # what is known about new versions; dismiss hides the notice for that version in show, doctor and on the board
ravenseat kickstart                 # which checks the project has and one next step, in plain words; changes nothing
ravenseat kickstart gates --apply   # sets the checks your project already has as gates
ravenseat kickstart add             # proposes the next step as a task; it starts only when you approve it
ravenseat guidance [guided|quiet]   # one switch for advice about CI, gates, lockfiles and the budget; never a guard
ravenseat controls [dismiss|restore] # no gates or no CI config: dismiss stops the push question about gates and leaves one quiet line in push-check and doctor
ravenseat instructions [--plan]     # what Claude loads at start, and where each section could go; changes none of your files (--json)
ravenseat --version                 # the plugin's version
```

### Add and run

```
ravenseat add --file task.json      # add tasks
ravenseat fill --scratchpad <dir>   # start what the limits allow
ravenseat start <id> <id> ... --machine <name>[,<name>...]   # send tasks to other machines of yours, each with a list of its own (docs/machines.md)
ravenseat receive <ID>              # receive a finished track (with secretScan.atReceive on, also scans its commits for secrets: a hit blocks the merge)
ravenseat merge <ID>                # merge it (--allow-secret: past a secret found at receive, owner only, logged)
ravenseat merge <ID> --allow-no-test  # past the strict stop on a fix without a proven red test (gates.redOnBaseStrict), owner only, logged
ravenseat wiring <ID>               # a task's wiring items; each is carried out (--commit) or rejected before done
ravenseat review-item <ID>          # a task's review findings as items; each is fixed, placed or rejected before done
ravenseat review-item <ID> --defer-all-L   # every open LOW that may wait into one review-rest batch task
ravenseat pause --drain             # no new starts; what runs finishes
ravenseat resume                    # with no id: new tasks start again
ravenseat wait                      # waits in the background at no token cost until something needs the orchestrator
ravenseat open-codex                # starts Codex in this folder so that the queue can wake it when `ravenseat wait` ends
ravenseat rescue on|off|status       # the rescue pulse: prints the /loop line and CronCreate prompt for the checklist; starts nothing
ravenseat finding "<title>"         # a track notes something outside its scope (an idea, not a fix)
```

### Look

```
ravenseat show                      # short queue view (with one "ravenseat X is out" line at most once a day when a newer version is known)
ravenseat info <ID> [--history | --discussion]     # one task; --history: what happened with it, oldest first; --discussion: what was said and decided
ravenseat explain <ID>              # why one task stands where it stands, from the rules the queue starts by
ravenseat since [--window last-seen|24h|7d] [--json] [--mark]   # what happened while you were away: Done, Stuck, Waiting on you, Spend and the latest events (the board's "Since you left"); --mark moves the seen mark to now
ravenseat pulse-check               # the pulse in one read-only call: SILENT, or the actions with their next commands
ravenseat schedule [--json]         # the queue played forward: per focus step the expected end, the next tasks (rough); read only
ravenseat conflicts                 # predicted merge conflicts between running tracks and the base
ravenseat ask <ID> "<question>"     # ask about an earlier track without resuming it (/ravenseat:ask)
ravenseat plan show                 # plan register
ravenseat follow                    # follow-up entries
ravenseat board                     # the board: opens itself in your browser (the printed link has no key)
ravenseat board open                # opens the running board again, in a tab with its key
ravenseat board open --task <id>    # the same, on that card (--no-open prints the link without the key)
ravenseat help                      # the short list: the commands you use most, in groups
ravenseat help all                  # every command
ravenseat help <command>            # one command in full
```

### Decide

```
ravenseat decide                    # everything waiting on you, most impact first (/ravenseat:decide walks it; the board's Decisions room is the same list)
ravenseat proposals                 # the proposals waiting, and the auto-accept rules
ravenseat approve <ID>              # lets a proposal start (`ravenseat set <ID> cancelled` declines it)
ravenseat handover show             # the owner's rules and notes (handover.json)
ravenseat handover rule "<text>"    # an owner instruction to remember after compaction
ravenseat handover note "<text>" --until <date>  # a short-lived item the queue cannot show
```

### Checks and guards

```
ravenseat checks [--json]           # what the project has for checking its code (read from files, nothing runs) and suggestions (docs/checks.md)
ravenseat checks show <key>         # what a suggestion's investigation and plan cover
ravenseat checks plan <key>         # proposes its investigation and planning as a task (--approved: ready to run)
ravenseat checks dismiss <key>      # sets a suggestion aside (restore brings it back)
ravenseat checks packs [--apply]    # review signal packs for your stack, from the manifests; --apply writes review.packs
ravenseat checks turn-on <key>      # a card for an opt-in check that is off: writes its setting on in queue.config.json
ravenseat checks build-gate <class>@<area>  # Build as gate: one proposed gate task for a class the finding log keeps seeing
ravenseat checks quick-add <G-n>             # Add to gates.quick: that gate guard's command at the end of gates.quick (never removes one, never runs it)
ravenseat checks recipe <id> show|damp|auto  # your choice for one recipe: offered, kept off the card, or by its precision
ravenseat checks marker on|off      # the red dot on the Checks tab while an important suggestion is open
ravenseat checks off                # no Checks tab, overview or setup suggestions (on turns them back); guards are not touched
ravenseat checks restore <key>      # brings a card that was set aside back
ravenseat inspection                # failures that repeat in the gates or CI, counted (no task is added)
ravenseat guards                    # the guard registry (a tracked file) with "caught N times since built"
ravenseat guards add --from-task <ID> --kind gate --explain "..."   # records a guard (kinds: gate, instruction, review, none)
ravenseat guards add --kind gate --title "..." --explain "..." --class <failure class> --area <path>   # a guard against a failure class in one area (--area '*': the whole project)
ravenseat guards prove <G-ID>       # breaks a gate guard's code in a throwaway copy and says if the guard catches it (--budget <seconds>, --json)
ravenseat guards retire <G-ID>      # marks a guard retired; the entry stays
ravenseat gate "<failure class>"    # a known bug becomes a proposed gate task; gates.fromKnownBugs: propose, auto or off
ravenseat gates --quick --in <ID>   # the quick gates in that task's worktree, from any folder of the project (no cd first); --full and --precheck take --in too
ravenseat test <ID> <files...>      # the runner in tests.runFiles (e.g. "npx vitest run {files}") on those test files in the task's worktree, in a heavy slot; files must exist inside it
ravenseat heavy -- <command>        # runs a heavy command (npm test, vitest, a red team run) in a slot of the machine's gate queue; exits with its code
ravenseat surface                   # git hooks and config that run code, against what was accepted; changes nothing
ravenseat surface accept --by owner # accept the current state (after installing a hook tool, changing git config)
```

### Recover and clean up

```
ravenseat doctor [--all] [--fix]    # health check: node, hooks, config, state, worktrees, budget, safety baseline, keys in approved commands and .mcp.json, broad shared permissions and the project .gitignore when turned on, a .dockerignore that lets .claude/ or the data folder into a container build (WARN, only with a Dockerfile or Containerfile) (--all adds CI cost tips), an INFO row `links` with counts of open tasks' broken links (only with a finding, links.doctor), and an INFO row `agents-md` when a CLAUDE file keeps AGENTS.md from loading, an INFO row when a newer ravenseat is out; --fix writes the project's .gitignore from the settings first
ravenseat undo <ID> [--dry]         # takes a merged task back out with one new local commit, after y/N; --dry only shows the plan
ravenseat attempt list <ID>         # the task's attempts; `ravenseat attempt close <ID> --outcome <...>` closes a stuck one
ravenseat unlock                    # who holds the queue lock; changes nothing (--force --by owner releases it)
ravenseat store [--json]            # the data folder's state files by family (lib/store/families.js), unknown entries and orphaned tmp files; changes nothing
ravenseat store sweep --tmp [--dry] # removes orphaned *.tmp files (dead pid, older than 10 min); --dry lists them only; refused from a track worktree
ravenseat store journal drop <id>  # sets a failed store journal (doctor names it) aside in .journal/failed/; nothing is deleted; refused for one doctor --fix can still finish
ravenseat tidy                      # merged worktrees (anywhere on disk) and branches left behind, with sizes; changes nothing
ravenseat tidy --execute            # removes only the merged, clean, unlocked ones no active task uses, after y/N (--yes skips it)
ravenseat tidy --worktree <path>    # one named worktree by the same rules, without the age rule; --execute removes it and its merged branch
```

### Cost and capacity

```
ravenseat cost                      # USD per merged change, cost per task (all runs), then per class
ravenseat cost --reads              # the files tracks most often read whole: candidates for a catalog excerpt or a split
ravenseat cost --context            # what tool results cost while they stay in context: carry per source, per compaction period, avoidable repeats
ravenseat cost --polls              # agents that keep checking a running test's output: episodes, poll-only requests, cache read, per agent type and track
ravenseat cost --by-model           # per model and class: USD per merged task, fix rounds per task by cause, findings H/M; --split <row field> for effort etc.
ravenseat calibrate                 # how far minute and cost estimates are off, per class
ravenseat limit [<name> <value>]    # shows the limits, or sets one: maxConcurrent, dailyBudget <usd|off> and more
ravenseat machine [--measure]       # cores, memory, free memory and a suggested maxConcurrent (an estimate); --measure times one quick and one full check when no track runs
```

### Privacy and secrets

```
ravenseat share status             # whether the queue's own files are in git, the repo's visibility and what git tracks in the data folder
ravenseat share on [--include <file> ...] --yes   # off by default: queue.json and plans.json in this repo's git, for the people in it (a copy to restore: ravenseat backup); explains first, a public or unknown repo also needs --public-ok
ravenseat share off                # the whole data folder is private again
ravenseat backup on <repo or path> [--every <hours>] [--create-private] --yes   # off by default: the queue, plans and missions to a private repo of their own, every 6 hours, by itself; explains first; a public repo is refused
ravenseat backup status|now|off    # when the last one was and what was masked or left out; one backup at once; no more backups (the copies sent stay)
ravenseat backup restore <repo or path> [--project <name>] [--machine <name>] [--yes]   # a backup back into a fresh clone, also before init; shows what it found first; the queue here is copied to before-restore/ and replaced whole
ravenseat private add <path> [--no-read]   # a folder or file of yours that stays out of git (and, with --no-read, out of the agents' reads)
ravenseat private list|remove <path>       # the private paths, or take one out
ravenseat secrets clean [--dry-run] --yes  # removes approved commands that hold a key, after a copy in the data folder; never shows the rule
ravenseat secrets scan [--history [N] | --all-history] [--json]   # keys in every tracked file and the last N commits; file:line, rule and a hash, never the value; changes nothing
ravenseat secrets ignore|unignore <hash>   # sets a false alarm from the scan aside by its hash, or brings it back
```

### GitHub

```
ravenseat issues list [--label x]   # GitHub's open issues (your gh login, read only) and where an import would put each
ravenseat issues import 12 14       # proposes each: a plan in the Inbox, or with --as task a proposed task; nothing starts (--with-body keeps the body as a reference file)
ravenseat issues report [--post]    # after a push: preview, then comment on or close the linked issues (issues.onPush, off); asks first
ravenseat push-check --feature <n>  # is this feature done, what is open in it, and what else a push sends now (never the verdict)
ravenseat pr [--name <n>] [--post]  # one draft pull request per batch from ravenseat/batch-<date>[-<n>] (push.pr, off); preview, then asks
ravenseat pr follow                 # merge.deliver pull-request: ask GitHub about each task's open pull request now (the pulse does it by itself)
ravenseat release-notes [<tag>]     # local notes since a tag, Added/Changed/Fixed/Hardened; --github --tag <t> --post creates a draft release
```

### Extend

```
ravenseat plugins                   # the hooks and plugins of this project, on or off; adding and making one: docs/queue/plugins.md
ravenseat helpers                   # helper agents: on/off and what they cost
ravenseat helpers add <file.md>     # a custom helper: copied, scanned, off until approved
```

How to add, make and share a plugin: [Ravenseat plugins](queue/plugins.md).

### Skills

Type these in the chat: `/ravenseat:queue`, `/ravenseat:decide`, `/ravenseat:board`, `/ravenseat:setup`, `/ravenseat:add-to-queue`, `/ravenseat:plans`, `/ravenseat:pick`,
`/ravenseat:review`, `/ravenseat:ask`, `/ravenseat:parallel-wave`, `/ravenseat:kickstart`, `/ravenseat:tune`, `/ravenseat:add-helper` and `/ravenseat:start` ([daily use](guide.md#daily-use)).
Claude cannot start `setup`, `kickstart`, `tune`, `add-helper` or `start` for you; the others also start when you ask in plain words.

Which command does the same as a board action: see [CLI parity](cli-parity.md). The full command and
configuration reference is in the [queue reference](queue.md).
