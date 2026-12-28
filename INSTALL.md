# Install instructions (for Claude Code)

**This is the vendored install for Claude Code: every file is copied into the project.** Most people want the plugin
instead: follow the [Quick start](README.md#quick-start) in the README and stop reading here. Use one of the two, never
both in the same project: each brings its own hooks, so they would run twice.

These instructions are written TO Claude Code. The user has downloaded this repository and asked you to install it
into their project. Follow the steps in order, and ask the user where a step says ASK. Do not push anything.

A vendored install has no `ravenseat` command on the PATH. Where another page says `ravenseat <...>`, run
`node scripts/orchestrator/ravenseat.mjs <...>` from the project folder, and where it says `/ravenseat:queue`, type
`/queue`.

The recommended way is the Claude Code plugin at
project scope (in a terminal in the project's folder: `claude plugin marketplace add https://raw.githubusercontent.com/vegardjorg/ravenseat/main/.claude-plugin/marketplace.json --scope project`,
then `claude plugin install ravenseat@ravenseat --scope project`, then `/ravenseat:setup` in Claude Code; this URL
fetches only the plugin folder, and a fork edits the `url` in `.claude-plugin/marketplace.json` first). The other
scopes, and a pinned copy kept in the project (`ravenseat pin-local`, git-ignored, nothing to commit), are in "Which
scope?" in `plugin/docs/guide.md`.
If the user has not chosen, ASK which they want before you copy anything.

## 0. Check the prerequisites

- Node.js 20 or newer (`node --version`). The scripts use only Node built-ins; no npm packages are needed at run
  time. `vitest` and `jsdom` are dev dependencies of THIS repository, only for its own unit tests.
- The target project is a git repository with at least one commit. Note its main integration branch (often `main`,
  sometimes `develop` or `staging`).
- Run `claude plugin list` in the target project. If it shows `ravenseat` turned on there, stop and ASK: keep the plugin
  (then this install is not needed), or uninstall it first.
- Note whether the target has a `.claude/settings.json`, `.claude/skills/` or `.claude/agents/` already. The
  installer never overwrites existing files without `--overwrite`; tell the user about any file it skipped.

## 1. Run the installer

From this repository's folder:

```
node scripts/install.mjs <path-to-target-project> --dry     # dry run: shows what would happen
node scripts/install.mjs <path-to-target-project>
```

It copies:

| From | To (in the target) |
|---|---|
| `plugin/scripts/orchestrator/` (without tests) | `scripts/orchestrator/` |
| `plugin/skills/*` (except setup) | `.claude/skills/` (add-helper, add-to-queue, ask, board, decide, kickstart, parallel-wave, pick, plans, queue, review, start, tune) |
| `plugin/agents/*` | `.claude/agents/` (track, track-d, the reviewers, ask, triage and researcher) |
| `plugin/docs/` | `scripts/orchestrator/docs/` (what the skills and agents point to) |
| `plugin/docs/mission-template.md` | `docs/queue/` (the project's own copy, yours to edit) |
| `plugin/CLAUDE.queue.md` | `CLAUDE.queue.md` |
| `plugin/queue.config.example.json` | `queue.config.json` (only if missing) |
| `plugin/.claude-plugin/plugin.json` (the version) | `scripts/orchestrator/ravenseat-version.json` (the board's update banner compares it) |

In the copied Markdown, `ravenseat <...>` becomes `node scripts/orchestrator/ravenseat.mjs <...>` (there is no `ravenseat` on PATH without
the plugin), and paths to the plugin's skills and docs become the copied ones. It merges `plugin/settings.queue.json` into `.claude/settings.json` (adds missing keys and hooks, keeps every
existing value; older shell-form queue hooks are rewritten to exec form, `"command": "node"` with the script in `args`), and adds `scripts/.queue/` and `.claude/worktrees/` to `.gitignore`.

If a skill or agent with the same name already exists in the target, ASK the user whether to keep theirs, rename one,
or rerun with `--overwrite`.

## 2. Configure

Open `queue.config.json` in the target and fill in, asking the user where you are not sure:

- `projectName`: a short name.
- `baseBranch`: the integration branch tracks branch from and merge into.
- `gates.quick` and `gates.full`: the project's real check commands (type check, lint, tests). Read `package.json`
  scripts (or the equivalent for the stack) and propose them; empty lists are allowed (gates then pass trivially).
- `migrations`: only if the project has database migrations (folder and file name pattern). Otherwise leave `folder`
  as `null`.
- `areas`: ASK the user which areas the product has (for example "auth", "billing",
  "mobile"). Use their answer for `areas` and `projectAreaSuggestion` (old names, still read: `modules` and
  `projectModuleSuggestion`). A project with no area needs no entry.
- `reviewers`: reviewer agents per class. The default (`reviewer` for D, `reviewer` + `reviewer-security` for D+)
  is a good start.
- `board.port` and `board.title`: the board's port (default 2000) and title.

Keys starting with `_` or `$` are comments and are ignored.

## 3. Hook it into CLAUDE.md

Add this line to the target's `CLAUDE.md` (create the file if it does not exist):

```
@CLAUDE.queue.md
```

Tell the user that `CLAUDE.queue.md` contains the queue rules (batch push, pathspec commits, worktree rules) and that
they can edit it.

## 4. First run

In the target project:

```
node scripts/orchestrator/ravenseat.mjs init
node scripts/orchestrator/ravenseat.mjs show
node scripts/orchestrator/ravenseat.mjs plan show
```

`init` creates the queue in `scripts/.queue/` (gitignored) with one example project `example` (prefix `EX-`). The smoke
test below deletes it again; to keep it as your first project instead, run
`node scripts/orchestrator/ravenseat.mjs project example --rename <your-id>` (it moves the id everywhere). The plan register file is created on the first `plan` write. Then run
`node scripts/orchestrator/ravenseat.mjs plan areas` to create the areas from `queue.config.json`.

Is there a backup of the queue from another computer? `node scripts/orchestrator/ravenseat.mjs backup restore <repo or path>`
shows what is in it, and brings it back with `--yes`.

## 5. Smoke test

Write this to `scripts/.queue/demo-task.json` with the Write tool (a quoted `--json '...'` breaks in PowerShell and cmd):

```
{"id":"EX-1","title":"Demo task","domain":"demo","class":"U","project":"example","feature":"Demo","mission":"Write a one-paragraph note about the repository layout.","value":5,"content_min":60}
```

```
node scripts/orchestrator/ravenseat.mjs add --file scripts/.queue/demo-task.json
node scripts/orchestrator/ravenseat.mjs show
node scripts/orchestrator/ravenseat.mjs next
node scripts/orchestrator/ravenseat.mjs board
```

Open the board URL it prints (it contains an access key), check that EX-1 is shown, then stop the board (the pid it printed, or Ctrl+C in
its terminal; never kill node by name). Clean up: cancel the demo task with
`node scripts/orchestrator/ravenseat.mjs set EX-1 cancelled`, then remove the example project with
`node scripts/orchestrator/ravenseat.mjs project example --delete` (skip that if you renamed it). If `next` says THE MACHINE IS
FULL, the load limit works on a busy machine; the install did not fail.

## 6. Bring in the user's own work

ASK the user: "Do you want me to look through your own notes, TODOs and plans (for example `docs/`, `TODO.md`,
`ROADMAP.md`, code comments with TODO/FIXME, and GitHub issues if `gh` is available) and add them as plan entries or
queue tasks?"

If yes:
1. List what you found (file, short title) and propose for each: plan entry (`node scripts/orchestrator/ravenseat.mjs plan new`) for ideas and larger
   plans, queue task (`node scripts/orchestrator/ravenseat.mjs add`) for concrete, ready work. Show the proposal before writing anything.
2. Plan entries you create without the user's priority get `"priority": "owner"`, `"maturity": "idea"`,
   `"priority_set_by": "agent"` and a one-sentence `priority_reason`. Each entry needs an existing `project`
   (create projects first, from the user's answer about areas) and `sources` as `[{ "path": "<path>" }]`.
3. Queue tasks you add here go straight to `waiting` and can start at once, so add only the ones the user said yes to
   in step 1. Only tasks an agent adds (`added_by` is a track id, a reviewer or an "... agent") start as `proposed` and
   wait for `node scripts/orchestrator/ravenseat.mjs approve <id>` or Approve on the board.
4. Never copy document contents into the register; point to them with `sources`.

If no: leave the queue empty. The user can run `/add-to-queue` later.

## 7. Commit

The worktree agents only see committed files, so the installed scripts, skills, agents and docs must be committed
before the first parallel run. Commit with a pathspec, for example:

```
git add scripts/orchestrator .claude/skills .claude/agents .claude/settings.json docs/queue CLAUDE.queue.md queue.config.json .gitignore CLAUDE.md
git commit -m "chore: install Ravenseat work queue" -- scripts/orchestrator .claude/skills .claude/agents .claude/settings.json docs/queue CLAUDE.queue.md queue.config.json .gitignore CLAUDE.md
```

Do not push unless the user asks.

## 8. Tell the user how to start

Say first: start a new session in the project, so the queue's rules (`CLAUDE.queue.md`) load.

- `/start` to open a session cheaply before pasting a task (it only answers "ready"). For the queue state,
  run `node scripts/orchestrator/ravenseat.mjs show`.
- `/queue` to run this chat as the orchestrator, also to pick the work up again in a new chat.
- `/decide` to answer what waits on the user.
- `/add-to-queue` to turn a request into queue tasks, `/plans` for plan work, `/pick` to do one task by hand.
- The board: `node scripts/orchestrator/ravenseat.mjs board`.
