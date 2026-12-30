# Board actions and their commands

Look up a board action here to see what it changes, who it is recorded as, and the `ravenseat` command or Claude Code
skill that does the same. The board is optional: you can run the queue without it.

One action has no command yet: the lawyer package draft ([Gaps](#gaps)). The tables cover the actions that have been
mapped; [Not in the tables](#not-in-the-tables) names the rest that is known. For how the board looks and works, see
[the board](board.md). For every command, see [everyday commands](queue/commands.md). Reads (state, statistics, plans,
documents, the cloud bundles, the plan check) are left out: `ravenseat show`, `ravenseat state`, `ravenseat cost`,
`ravenseat plan …` and the other read commands cover them.

How to read the columns:

- **Command.** "Same command" means the board server runs exactly that command, so the queue's rules and its log are the
  same on both surfaces.
- **Recorded as.** The name the board passes. `owner` is your own decision, `theBoard` is a change made on the board, and
  "no name" means the command gets none. In the terminal, you pass the name yourself with `--by` where the command takes it.
- **Route.** The board's own API address, for those who read its code.

## Waiting on the owner

`/ravenseat:decide`, or the board's **Decisions** tab, walks only what waits on you.

| Board action | Command | Recorded as | Route |
| --- | --- | --- | --- |
| Answer an owner question (a choice, or your own words) | `ravenseat resolve <id> --choice <n> --by owner` or `--answer "<text>"` (same command); `/ravenseat:decide` | `owner` | `/api/action` `resolve` |
| Keep an answer as a proposed design choice (the **Keep as design choice** toggle) | the same `resolve` with `--keep` (`catalog.captureAnswers`); later `ravenseat catalog propose --from-answer <id>` | `owner` | `/api/action` `resolve` with `keep: true` |
| QA ok (one or many) | `ravenseat qa ok <id...> --by owner` (same command); `/ravenseat:decide` | `owner` | `/api/action` `qa-ok` |
| QA deviation | `ravenseat qa deviation <id> "<what is wrong>"` (same command); `/ravenseat:decide` | `owner` | `/api/action` `qa-deviation` |
| Approve a proposal (one or many) | `ravenseat approve <id...> --by owner` (same command); `/ravenseat:decide` | `owner` | `/api/action` `approve` |
| Decline a proposal | `ravenseat cancel <id> --remark "declined[: reason]" --by owner`; `/ravenseat:decide` | `theBoard` | `/api/task-edit` `decline` |
| Keep a declined proposal or a set-aside Checks card as not building (**Keep as not building**, **Set aside, keep as not building**) | `ravenseat cancel <id> --remark "declined: ..." --keep --by owner`; `ravenseat checks dismiss <key> --keep [--why "..."]` (`catalog.captureAnswers`) | `theBoard`; no name for the Checks card | `/api/task-edit` `decline` with `keep: true`; `/api/checks` `dismiss` with `keep: true` |
| The Not building list in Decisions (read) | `ravenseat catalog show` (the "Not building" part) | nothing changes | the state's `notBuilding` |
| The Project catalog list in Decisions, grouped by kind (read) | `ravenseat catalog show` (the parts by kind) | nothing changes | the state's `catalogGroups` |
| The project direction on the Issues page (**Map the project**, **Edit**, **Approve**, **Accept** and **Decline**) | `ravenseat direction`; `ravenseat direction map --approved`, `approve --by owner`, `accept <change>`, `decline <change>`, `save --file <json>` | `owner` for an approval, no name for the rest | `GET /api/direction`; `/api/direction` with `do` |
| Release an old pick | `ravenseat release <id>` (same command); `/ravenseat:decide` | no name | `/api/action` `release` |
| Flag stuck work for the orchestrator | `ravenseat block <id> other --note "owner: looks stuck, please check"` (same command); `/ravenseat:decide` | no name; the note says owner | `/api/action` `flag-stuck` |
| Put a task started without an agent back in the queue | `ravenseat set <id> waiting` (same command) | no name | `/api/action` `requeue` |
| Answer a track's question so it continues | `ravenseat resume <id> --reason context --answer "<text>" --by owner` (same command) | `owner` | `/api/action` `track-answer` |
| The list itself (read), in the Decisions tab (the count on the tab is what waits on you) | `ravenseat decide`, `ravenseat decide --json`, `ravenseat decide --today` | nothing changes | none |

## Tasks and the queue

| Board action | Command | Recorded as | Route |
| --- | --- | --- | --- |
| Pause, continue a project | `ravenseat project <pid> --pause` or `--continue` (same command) | `owner` | `/api/action` `pause`, `continue` |
| Pick a task | `ravenseat pick <id> --by "<who>"` (same command) | the name you type | `/api/action` `pick` |
| Drag a card (priority, boost with dependencies) | `ravenseat edit <id> --json …`, `ravenseat edit-many` (same command) | `theBoard` | `/api/move` |
| Project lane priority | `ravenseat project <pid> --priority <n>`, `ravenseat edit-many` (same command) | `owner` for one lane, `theBoard` for several | `/api/lane` |
| Multi-select: edit, rank, batch in/out, pack | `ravenseat edit-many`, `ravenseat rank`, `ravenseat batch pack …` (same command) | `theBoard`; no name for pack | `/api/bulk`, `/api/action` `batch-*` |
| Undo (bulk and edits) | `ravenseat undo [--show] [--nr <n>]` (same command) | `theBoard` | `/api/undo` |
| Cancel, edit a task (detail panel) | `ravenseat cancel <id> --remark …`, `ravenseat edit <id> --json …` (same command) | `theBoard` | `/api/task-edit` |
| Focus (the plan view) | `ravenseat focus save …` (same command) | `theBoard` | `/api/focus` |
| Areas | `ravenseat area …` (same command) | no name | `/api/area` |
| Limits | `ravenseat limit <name> <value>` (same command) | no name | `/api/limit` |
| A setting in the gear's categories | `ravenseat settings set <key> <value>` (same command; a value that weakens a guard needs the board's slide, or `--i-understand --by owner` in the CLI) | `owner` when it weakens a guard, else no name | `/api/setting` |
| All settings by category (read) | `ravenseat settings [--advanced] [--all] [--changed] [--json]` | nothing changes | `/api/settings` |

## Settings, helpers and proposals

| Board action | Command | Recorded as | Route |
| --- | --- | --- | --- |
| Guidance, guided or quiet | `ravenseat guidance guided\|quiet` (same command) | no name | `/api/guidance` |
| Checks tab: add an investigation, set aside, bring back, turn on the stack packs or an opt-in check, tab on or off | `ravenseat checks plan <key> --approved`, `checks dismiss\|restore <key>`, `checks packs --apply`, `checks turn-on <key>`, `checks build-gate <class>@<area>` (Build as gate), `checks quick-add <G-n>` (Add to gates.quick), `checks on\|off` (same commands); CLI only: `checks recipe <id> show\|damp\|auto` (the tab lists the precision); use as gates: `ravenseat kickstart gates --apply` | no name | `/api/checks` |
| The red dot on the Checks tab | `ravenseat checks marker on\|off` | no name | `/api/setting` `checksPanel.marker` |
| Helper agents on or off | `ravenseat helpers on\|off <agent>` (same command) | no name | `/api/helper` |
| Add a custom helper | `ravenseat helpers add <file.md>` (same command) | no name | `/api/helper-add` |
| Auto-accept rules | `ravenseat proposals auto …` (same command) | `owner` when it is turned on, else no name | `/api/proposals` |
| Undo an auto-accept | `ravenseat proposals undo <id>` (same command) | no name | `/api/proposals-undo` |
| Cloud on or off | `ravenseat cloud on\|off` (same command) | no name | `/api/action` `cloud-switch` |
| A cloud setting | `ravenseat cloud set <setting> <value>` (same command) | `owner` when it weakens a guard, else no name | `/api/action` `cloud-setting` |

## Plugins

The board and the commands use the same library here, but the board does not run the command. A plugin runs on your
machine with your rights: see [plugins](queue/plugins.md) before you add one.

| Board action | Command | Route |
| --- | --- | --- |
| **Look up** a link or a folder, then **Add only** or **Add and turn on** | `ravenseat plugins add <link or folder>` | `/api/plugin` `look`, `fetch` |
| Update | `ravenseat plugins update <name>` | `/api/plugin` `update-look`, `update` |
| Remove | `ravenseat plugins remove <name>` | `/api/plugin` `remove` |
| Turn on or off | `ravenseat plugins enable <name>`, `ravenseat plugins disable <name>` | `/api/plugin` `on`, `off`; `/api/hooks` for a sample |
| **Make the folder** for your own plugin | `ravenseat plugins new <name> --event <event>` | `/api/plugin` `create` |
| Test, after a question (it runs for real) | `ravenseat plugins test <name>` | `/api/plugin` `test` |
| Take one power away | none; edit `may` in `queue.config.json` | `/api/plugin-power` |
| None, CLI only: pair a chat user | `ravenseat plugins pair <name>`, `ravenseat plugins unpair <name>` | none |

## Cloud sessions (with `features.cloud` on)

| Board action | Command | Recorded as | Route |
| --- | --- | --- | --- |
| Copy the cloud package | `ravenseat cloud-package <id>` (same command) | nothing to record | `/api/cloudPackage` |
| Started, completed, cancelled in cloud | `ravenseat cloud start\|done\|cancel <id>` (same command) | no name | `/api/action` `cloud-start`, `cloud-done`, `cloud-cancel` |
| None: what it needs, on and off | `ravenseat cloud setup`, `ravenseat cloud on\|off` | no name | none |
| Start a session, has it finished: the command to copy in the Cloud tab | `ravenseat cloud-start <id>`, `ravenseat cloud send <id>`, `ravenseat cloud check` | no name | none |
| None, CLI only: start several sessions before leaving | `ravenseat cloud-go [<sessions>] [--single] [--dry-run]` | no name | none |

## Plans room

| Board action | Command | Recorded as | Route |
| --- | --- | --- | --- |
| Prioritize, new entry, source, bulk edit, undo | `ravenseat plan …` (same command); `/ravenseat:plans` | the priority is set by `owner`, the change logged as `theBoard` | `/api/plan-prioritize`, `/api/plan-new`, `/api/plan-source`, `/api/plan-bulk`, `/api/plan-undo` |

## Not in the tables

- **Local view choices.** Theme, mascot bubbles and the remembered tab and view are in the browser's own storage, per
  viewer. Nothing in the queue changes, so there is no command.
- **A file the board writes.** The lawyer package draft, see [Gaps](#gaps).
- **Actions with a command, not mapped row by row yet:**
  - In Decisions: **Seen** (`ravenseat decide --seen`), approving protected files (`ravenseat edit <id> --add-files`),
    **Turn off** and **Apply approved** in away mode (`ravenseat away off|apply`), and GitHub issues
    (`ravenseat issues import|dismiss|later`).
  - On a task: **Take off hold** (`ravenseat continue <id>`), **Unhold** (`ravenseat edit <id> --unhold`), **Clear block**
    (`ravenseat unblock <id>`), and adding or removing a focus step (`ravenseat focus add|remove`).
  - On the queue: **Lift** a merge hold (`ravenseat pause --merges --off`) and **Resume** after a drain
    (`ravenseat resume`).
  - In Plans and the Inbox: `ravenseat plan capture`, `plan accept`, `plan decline`, `plan merge`, `plan verify`, and
    **Add to queue** on a plan (`ravenseat add --plan <id> --proposed`).
  - In Checks: a review of the base branch now (`ravenseat xreview now`).
  - The seen mark (`ravenseat since --mark`), hiding an update (`ravenseat update dismiss`) and recording a setup
    (`ravenseat setup --record`).

## Gaps

- **Lawyer package draft** (`/api/lawyerPackage`, Plans, Legal surface): the board writes the file directly; there is
  no `ravenseat plan lawyer-package` yet. It writes only a draft file in the project and changes no queue state, so it was
  left for its own task: a `ravenseat` command that wraps `queuePlan.lawyerPackage` with the same dry run and `replace`
  rule, which the board would then call.
