# Work queue reference: configuration

Look up a setting here: its key, its default, what it is used for and where it is saved. You rarely need the whole list.
To find the few that do not fit your machine or project, run `/ravenseat:tune`: it shows one difference at a time and
changes nothing before you say yes.

Part of the [work queue reference](../queue.md). What the limits and guards do when they stop something is in
[limits and safety](limits-and-safety.md), and how the checks work is in [checks and gates](checks-and-gates.md).

## Configuration

**Which value applies.** A setting has the value you wrote, or else the default of the mode you are in. Take this `queue.config.json`:

```json
{ "mode": "lite", "gates": { "quick": ["npm test"] } }
```

| Setting | In the file | In effect | Why |
|---|---|---|---|
| `gates.quick` | `["npm test"]` | `["npm test"]` | Your own value always wins |
| `dependencyFiles` | nothing | `warn` | The Lite default. With `"mode": "full"` it is `stop` |
| `baseBranch` | nothing | `main` | The same default in both modes |

The code default and the one setup gives you can differ. A project with no `mode` in the file runs in full mode, but
`ravenseat init` writes `lite` for a new project. `ravenseat settings <key>` shows the value now, where it comes from and
both defaults.

**How to read the tables.** Project-specific values live in `queue.config.json` at the project root (see `queue.config.example.json`): base branch,
branch prefix, gate commands, migration folder (optional), areas (`areas`) for the plan register, board port and title,
reviewer agents per class. Missing values fall back to safe defaults. `ravenseat settings` lists every public setting
by category with its value and default, and `ravenseat settings set <key> <value>` changes one (see Everyday commands).
A top-level key written twice in the file (a block added at the top of a config copied from the example, which already
has it lower down) is a `ravenseat doctor` WARN with the key and both line numbers: JSON keeps only the last one, so
the first did nothing. Merge them into one, or change one value in place with `ravenseat settings set`.

The tables below list the public settings, in the categories of `ravenseat settings` and the board's gear (one row per
public setting in the settings registry, `lib/settingsRegistry.js`, which puts together one file per area under
`lib/settings/`, where a new row goes; the list of public keys is `CORE` there, and a test keeps them in step and fails
when the number of public settings grows). A category with no public setting has no table here. The rest are
[internal settings](#internal-settings): still read, no longer listed. The last column marks a row **Advanced** (shown by `ravenseat
settings --advanced`), **Full mode only** (not used in lite; `ravenseat settings --all` says why) and **queue.json**
(saved only for you in the queue data, not in the project's `queue.config.json`; set it with `ravenseat settings set`,
`limit` or the board). A row without a mark is a basic setting in `queue.config.json` that both modes use. A value that
weakens a guard needs `--i-understand --by owner` (see `settings set` under Everyday commands), and `ravenseat doctor`
names every guard weaker than its default on its `settings` row.

Some settings have an effect only while another one is on: the CI watch numbers need `push.ciWatch` `github`, the gap
review numbers need `scopeNotes.driftGap`, the recipe damping needs the inspection queue and `learning.repeats`, a fix
without a test is only warned about with `gates.redOnBase` set. The registry names that parent on the row (`requires`),
and `ravenseat settings` marks it `[needs <key>]`, with `[no effect now: <key> is off]` while the parent is off. The
board says "Has effect only when ..." and dims the row. Nothing is hidden, and the value can be set before the parent.

`ravenseat settings <key>` shows one setting in full, with its explanation and the defaults in lite and full. A row
that guards against something (`protects` in the registry: every row that can weaken a guard, and guards such as the
gates, the read stop, the deploy commands and the allowed migration environments) says what in one sentence, on the
board ("Protects against: ...") and in that view.

### Project and git

<!-- settings-table:public-project:start -->

| Key | Default | Used for | Marks |
|---|---|---|---|
| `mode` | `full` (`ravenseat init` writes `lite` for a new project) | Lite runs the core loop with one task type; full adds classes, focus, the batch queue and the plan structure (see full-mode.md). `ravenseat mode lite\|full` switches. Switching an existing full project to lite (`mode lite`, `settings set mode lite`, `init --lite` or the board) softens `gitSurface` and `dependencyFiles`, so it is a weakened guard and needs `--i-understand --by owner`; a new project's first `init` gets lite without it | Basic |
| `baseBranch` | `main` | The integration branch every track is merged into and that is pushed in batches | Basic |
| `remote`, `branchPrefix` | `origin`, `queue/` | The push remote (also for cloud sessions); track branches are named `<prefix><task id>` | Advanced |
| `productionBranch` | `null` (unknown) | The branch that goes live; `ravenseat doctor` warns when it equals `baseBranch` (every batch push would go to production) | Basic |
| `sharedLinks` | `["node_modules"]` | Folders linked into each worktree instead of reinstalled | Advanced |
| `repos` | `{}` | Other repos by short name, relative to this repo's root (`{ "repo-b": "../repo-b" }`). `depends_on` may then hold `repo-b:T-012`: the task waits until T-012 is done in repo-b's queue (queue.json and its archive, read only, never written). A missing repo, unreadable file or unknown id keeps it waiting with one reason line; add and edit refuse an unknown repo name with the known ones. Repo names are lower case | Advanced |

<!-- settings-table:public-project:end -->

`ravenseat pin-local [--dir .ravenseat] [--refresh] [--yes]` (a pinned copy of the plugin kept in the project, see
[Which scope?](../guide.md#which-scope)) has no settings row: it is a manual command that runs only when you type it and
writes only under its folder (and one line in `.git/info/exclude` with `--yes`).

### Limits and cost

<!-- settings-table:public-limits:start -->

| Key | Default | Used for | Marks |
|---|---|---|---|
| `limits.maxConcurrent`, `limits.dailyBudget`, `limits.nightRun`, `limits.nightWindow` | `5`, `null`, `true`, `23-06` (`null` = no daily budget) | How many agents run at once; the daily quota (no new tasks once today's usage reaches it); the night pause and its hours (`ravenseat limit <name> <value>`) | queue.json |
| `usageLimit.pause` | `true` | At the subscription's usage limit no new tracks or fix rounds start until the reset time (`ravenseat limit usageLimit clear` lifts it early) | Advanced |
| `models` | `{}` (each agent file's model, opus) | Model per agent, e.g. `{ "reviewer-docs": "sonnet" }`: printed as `model=<m>` on the start lines and passed to the Agent tool (opus, sonnet, haiku, fable; an unknown value is ignored). `byClass` and `effortByClass` in it set model and effort per task class, see below | Advanced |

<!-- settings-table:public-limits:end -->

**Model and effort per task class.** `ravenseat settings set models.byClass.<class> <model>` and
`models.effortByClass.<class> <effort>` (`low`, `medium`, `high` or `max`) set what the next track of a class (`U`, `K`,
`D` or `D+`) starts with; `none` removes the value. The first one that is set wins:

1. the task's own `model` or `effort`;
2. the class: `models.byClass.<class>` for the model, `models.effortByClass.<class>` for the effort;
3. the client's default: for Claude Code `models.track` or `models.track-d`, then the agent file's model. The default
   effort is `high` for `D` and `D+` and `medium` for `K` and `U`.

Example: after these two commands a `K` task starts on sonnet with low effort, a `K` task with `"model": "opus"` starts
on opus with low effort, and a `D` task still starts on the client's default.

```text
ravenseat settings set models.byClass.K sonnet
ravenseat settings set models.effortByClass.K low
```

In the file a class can also hold both, `"byClass": { "D": { "model": "opus", "effort": "high" } }`; setting only the
model keeps that effort, and `effortByClass` wins over it. A model name Claude Code does not take is saved for the other
clients with a warning: in Claude Code the class then runs on the default model. `ravenseat doctor` names such a name,
and a class, model or effort in the file that is ignored. On the board, Settings has the same values as a Models card:
Standard, Save tokens or Highest quality, and a row per task type under Adjust.

### Machine load

<!-- settings-table:public-load:start -->

| Key | Default | Used for | Marks |
|---|---|---|---|
| `gateQueue.slots` | `1` | [The queue for heavy gates](limits-and-safety.md#the-queue-for-heavy-gates): how many heavy `--quick`/`--full` runs may run at once on the machine | Advanced |
| `tests.runFiles` | `null` | The command `ravenseat test <id> <files>` runs in the task's worktree, in a heavy slot, e.g. `npx vitest run {files}` (`{files}` = the named test files; without it they are appended). Empty = `ravenseat test` refuses | Advanced |
| `gates.failFast` | `false` | `true` = a `ravenseat gates --full` run starts no command after the first red or timed-out one (e.g. `npm run redteam` after a red `npm test`); each skipped command gets a `SKIPPED` line, the run stays red and gets no file or command rerun, so a flaky-green rerun never stands in for the commands that did not run. `false` = every command runs | Advanced |
| `tracks.autoMerge` | `false` | Off: no automatic merge takes a task a launcher started (`ravenseat run --once --auto-merge`, the pulse's auto batch and its merge of one); `ravenseat merge <id>` by hand does. And `run --once --auto-merge` is refused while `tracks.launch` is on or a plugin is picked in `pluginDecides.launch`. On: they merge launched tracks like in-chat ones, with no extra condition. A weakened guard (`--i-understand --by owner`): launched tracks run without the agent guards, and nobody sees their code before it is on the base branch; doctor names it | Advanced |

<!-- settings-table:public-load:end -->

### Gates

<!-- settings-table:public-gates:start -->

| Key | Default | Used for | Marks |
|---|---|---|---|
| `gates.quick`, `gates.full` | `[]`, `[]` | Commands `gates.mjs` runs (empty = green); set them up with `ravenseat kickstart gates`. Each command gets `QUEUE_GATE_BASE`, the commit to diff against: the fork point in a track's worktree, the merged track's fork point after `ravenseat merge`, unset with no own commits (a gate that needs it should then check everything); a command may also name it as `{base}` in its text (`gates.targeted`, e.g. `npx vitest run --changed {base} --passWithNoTests`; never filled in a `--full` run), and `QUEUE_GATE_RUN`: `own` in a track's own run (its worktree, no `--evidence`), `evidence` otherwise. In an `own` run a command that exits 78 ran nothing on purpose and shows `NOT RUN` (exit 4, never green and never red): `node scripts/test-changed.mjs --gate` does that when its pick is the whole suite, which receive and the full suite before push run anyway | Basic |
| `gates.precheck` | `null` (the standard checks) | The fail-fast precheck `ravenseat gates --precheck` runs before the full gate, stopping at the first red check: commands or `{ name, command, files, budgetSec }`, with `{changed}` (the changed files against `baseBranch`) or `{file}` (once per file); `null` = `node --check`, `tsc --noEmit`, eslint and related tests when the project has them (nothing when the quick gate is a `docker` or `podman` line), `[]` = off (see orchestration.md) | Advanced |
| `gates.timeoutSec` | `null` (= `baseGate.timeoutSec`, 900 s) | The time limit (timeout) for the whole list when a D or D+ track runs its own gates (`ravenseat gates --full` in its worktree, without `--timeout-sec`): a gate over it is stopped and not green (its line says `TIMEOUT`, and it gets no flaky rerun), so a hanging test cannot hold a track. `0` = no budget. `receive` and `merge` pass `baseGate.timeoutSec` themselves; the main checkout gets `baseGate.timeoutSec` x 2 unless one is passed | Advanced |
| `baseGate.enabled` | `auto` | After a merge the base branch's new tip is checked; a red base stops further merges until it is green | Advanced |

<!-- settings-table:public-gates:end -->

### Tests and evidence

<!-- settings-table:public-tests:start -->

| Key | Default | Used for | Marks |
|---|---|---|---|
| `gates.redOnBaseStrict` | `false` | A fix needs a red test first (see "Red on base"): a fix task whose red on base verdict is `no-tests` or `unproven` always gets one warning at `receive` and the finding log status `fixed-without-test`. `true` = `merge` also stops on a fix without a proven red test; `merge --allow-no-test` goes past it (owner only, logged as `no-test-overridden`) | Advanced |
| `testWeakening.enabled` | `true` | `receive` warns, never stops, about deleted test files, test files moved out of the test paths and skip or focus markers on added lines in test files (`.skip(`, `.only(`, `xit(`, `it.todo(`, `@pytest.mark.skip`, `pytest.skip(`, `@unittest.skip`, `#[ignore]`, `t.Skip(`, `@Disabled`, `@Ignore`, `pending(`, `markTestSkipped` ...): one `WARN test weakening:` line and a `Test weakening` section in `00-package.md` | Basic |

<!-- settings-table:public-tests:end -->

### File and read guards

<!-- settings-table:public-files:start -->

| Key | Default | Used for | Marks |
|---|---|---|---|
| `protectedPaths` | `[".claude/", "**/.claude/", ".claude-plugin/", ".githooks/", ".husky/", "lefthook.yml", ".lefthook.yml", "lefthook-local.yml", ".github/", ".vscode/", ".mcp.json", ".ravenseat/", "CLAUDE.md", "CLAUDE.local.md", "AGENTS.md", ".agents/", "**/.agents/", ".cursor/", "**/.cursor/", ".codex/", "GEMINI.md", ".gemini/", "**/.gemini/", "opencode.json", "opencode.jsonc", ".opencode/", ".grok/", ".github/copilot-instructions.md", ".npmrc", ".yarnrc", ".yarnrc.yml", ".pnpmfile.cjs", ".gitattributes", "eslint-rules/", "scripts/orchestrator/", "plugin/scripts/orchestrator/", "plugin/hooks/", "plugin/agents/", "plugin/skills/", "plugin/.claude-plugin/", "queue.config.json", "CLAUDE.queue.md", "settings.queue.json", "docs/queue/catalog/", ".ravenseat/queue/catalog/", "docs/queue/briefs/", ".ravenseat/queue/briefs/", "package.json", "package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lock", "bun.lockb", "poetry.lock", "uv.lock", "Pipfile.lock", "Cargo.lock", "go.sum", "Gemfile.lock", "composer.lock", "requirements*.txt", "go.mod", "Gemfile", "pom.xml", "build.gradle", "build.gradle.kts", "composer.json", "vitest.config.*", "vitest.workspace.*", "jest.config.*", "playwright.config.*", "cypress.config.*", "karma.conf.*", ".mocharc*", "tsconfig*.json", ".eslintrc*", "eslint.config.*", "biome.json*", "pytest.ini", "tox.ini", "setup.cfg", "conftest.py", "pyproject.toml", "mypy.ini", ".coveragerc", ".flake8", ".golangci.*", "Cargo.toml", "Makefile", "Justfile", "justfile", ".pre-commit-config.yaml", "phpunit.xml*", ".rspec"]` (hooks, settings, agents, skills, the orchestrator scripts, the queue config, `package.json`, and the test, lint and type configs) | Merge guard: paths a track may only change when its task owns them (`owned_files`/`shared_patch`), else `merge` stops with exit 4 or warns, by path (see `mergeGuard.mode`). `"folder/"`, `"dir/file"`, a bare file name (any folder) or a glob with `*` or `?` (without a slash: the file name in any folder; with one: the path from the root, `**/` = any folders). The config defaults: `vitest.config.*`, `vitest.workspace.*`, `jest.config.*`, `playwright.config.*`, `cypress.config.*`, `karma.conf.*`, `.mocharc*`, `tsconfig*.json`, `.eslintrc*`, `eslint.config.*`, `biome.json*`, `pytest.ini`, `tox.ini`, `setup.cfg`, `conftest.py`, `pyproject.toml`, `mypy.ini`, `.coveragerc`, `.flake8`, `.golangci.*`, `Cargo.toml`, `Makefile`, `Justfile`/`justfile`, `.pre-commit-config.yaml`, `phpunit.xml*`, `.rspec`. Also `.husky/`, lefthook, `.npmrc`, `.yarnrc(.yml)`, `.pnpmfile.cjs`, `.vscode/`, `.gitattributes`, the project catalog `docs/queue/catalog/` ([the project catalog](../catalog.md): a track changes it only when its task owns it), and `CLAUDE.md` and `.claude/` at any level. The match ignores case (`.CLAUDE/` is `.claude/` on Windows and macOS). Two forms: a list REPLACES the defaults (copy the entries you keep; `[]` drops them all), and `{ "add": [...], "remove": [...] }` changes them without copying: `add` extends the defaults, `remove` takes paths out of them. Neither form frees the floor (the queue config, `.claude/`, git hooks, `CLAUDE*.md`, `settings.queue.json` and the queue scripts): a floor path in `remove` stays protected. `ravenseat doctor` gives an INFO line per `remove` entry, and leaving out or removing a default path is a weakened guard | Advanced |

<!-- settings-table:public-files:end -->

### Command and secret guards

<!-- settings-table:public-guards:start -->

| Key | Default | Used for | Marks |
|---|---|---|---|
| `secretScan.atReceive` | `false` | Off by default (a new check is opt-in: `setup` tips about it once, and the Checks tab has a card with "Turn on"). On: `receive` scans the track's own commits (`<baseBranch>..<branch>`, every commit) with the same patterns, test and fixture exceptions and time limit as the push check. A hit opens the blocker `secret-found` with file:line and the rule, never the value, and `merge` refuses until a clean receive (the fix round takes the key out of the branch history), `unblock`, or `merge --allow-secret` (owner and orchestrator only, logged as `secret-overridden`). A scan that does not finish only warns. A fake secret in a test (`secretScan.testPrefix`, under Merge and push) stops nothing and is named and logged instead | Advanced |
| `secretScan.enabled` | `true` | Secret check before a plain push of the base branch from the main session: the added lines of every commit in `<remote>/<baseBranch>..<baseBranch>` are scanned (gitleaks when on PATH, else built-in patterns, JWTs, URI passwords and `.env` files included) and a hit asks with file:line, never the value. A first push (no remote ref) scans the branch, minus what the remote has on other branches. A scan that does not finish (over `maxBytes`, over `timeoutMs` per git or gitleaks call, over the 6 s the whole scan has, any error) asks too, and says why; it never stops the push by itself. The 6 s stay below the push guard's own 25 s and the hook's 30 s limit, so a larger `timeoutMs` cannot let the hook be killed | Advanced |
| `deployCommands` | `[]` | Commands that deploy, e.g. `["vercel --prod", "fly deploy"]`: the push guard asks before any command that starts with one of them, from an agent or the main session (a prefix match after env prefixes, so `npx vercel --prod` needs its own entry; a command inside `bash -c "..."`, `( )` or `cmd /c` is seen too). Empty = off | Basic |
| `approvals.ask` | `false` | Off by default (your chat yes is your word); `true` turns on Claude Code's own permission dialog before the main session's overrides (see "The main session's overrides ask you"): `merge` with `--allow-*` or `--force*`, `--i-understand`, `--by owner` or `--by theBoard`, `--set-by owner`, `surface accept`, `owner-log accept`, `helpers approve`, a call to the board's API, and a direct Write or Edit of a main tree control file. It does not cover the question before a `gh` command that is not a read (`gh-write`): that one always asks, also with this setting `false`. In the permission modes `dontAsk` and `bypassPermissions` it is a denial with the way out (run it in your own terminal). The ordinary commands never ask. `false` (the default) = no question; the queue's agents stay denied, and a GitHub write (`gh-write`, `outbound-github`) and an owner-mode push still ask. Turning it on needs no confirmation; turning it off from on asks for `--i-understand`, and the default is never listed as weakened. With it off and `permissions.queueWork` or `permissions.queueRead` on, a main-session `resolve`, `decide --seen`, `plan` (`--set-by owner`) or `catalog` call with `--by owner` and no readable `--owner-said "<your latest chat message, word for word>"` is denied at once with that fix (rule `owner-said-missing`), never a dialog; `decide --apply` and `--apply-recommended` keep their dialog | Advanced |

<!-- settings-table:public-guards:end -->

### Merge and push

<!-- settings-table:public-push:start -->

| Key | Default | Used for | Marks |
|---|---|---|---|
| `push.mode` | `owner` | `owner` = push only on the owner's word; `threshold` = the orchestrator may push on READY or LARGE, never BLOCKED (`ravenseat push-check` prints READY, NOT YET, BLOCKED or LARGE); `per-merge` = the queue itself pushes after each merge. A change towards automatic needs `--by owner --owner-said "<your line>"`. See [The three push modes](#the-three-push-modes) | Basic |
| `push.pr` | `off` | `draft`: push-check points to `ravenseat pr`, which opens one draft pull request per batch from `ravenseat/batch-<date>`, after a preview and your yes; the branch must be in `push.allowBranches` (`ravenseat setup --preset team` adds it). `off`: push-check does not mention it, and the command still works when you ask for it | Basic |
| `push.ciWatch` | `off` | The optional CI watch after a batch push: `"github"` (needs `gh`) makes push-check print `ravenseat push-check --watch-ci <sha>` for the orchestrator to start in the background. A failed check gives one fix task `CI-<sha7>` and a red base (exit 9), an infrastructure failure an owner question `ci-<sha7>-infra` and no freeze, a timeout exit 10. Local gates stay the rule (see orchestration.md, Batch push) | Advanced |
| `push.ciProof`, `push.ciProofWorkflows` | `false`, `[]` | The CI proof (DP-5): `true` (needs `--i-understand`; doctor reports it) lets push-check and the push guard accept a tip with no green local full gate run (and no delta proof) when every workflow named in `push.ciProofWorkflows` (the workflow name as in the Actions tab) has, per workflow file and per event (`push` and `pull_request` only), its newest run on exactly that commit completed with conclusion `success`, and at least one of them is a `push` run (a `pull_request` run never proves it: gh does not say which branch the PR targets). One `gh run list --commit <sha> --repo <the push remote's repo>` (the CI watch's call, up to 200 runs), never a wait: a pending, skipped, neutral or failed run, another sha, no push run, exactly 200 runs back, a remote that is not plainly a GitHub repo, `gh` missing or not logged in is no proof, and push-check says why in one line. It also counts over a red local run on the tip, and push-check then says that the local full run there was red. Changing a non-empty `push.ciProofWorkflows` also needs `--i-understand`. It fits a commit CI already ran on for a push to a branch, not a fresh local commit. A text change needs no new run: when only plain docs (such as the root `README.md`) changed since the newest commit on the remote base branch, and CI is green on that commit, push-check says READY and names it (one more `gh` call; `gates.deltaProof` `false` turns this off). `false` = only a local full gate or delta proof counts; an empty list = no CI proof | Advanced |
| `push.prepushRequired` | `true` | With `push.prepush` set (the short local run, for example `npm run prepush`), a plain push of the base is BLOCKED until the tip has a green full gate, in push mode `threshold` and `per-merge` and for an agent (with `owner` your word decides, and only a red run holds); a delta proof or, with `push.ciProof` on, a green CI run counts too. With `push.ciProof` on and no `gates.full`, a green `ravenseat prepush` on exactly the tip is what is needed: it records the run in `prepush-evidence.json` in the data folder, which only that command writes, and a missing, red, timed-out or other-tip record blocks with the line "run ravenseat prepush". `false` (needs `--i-understand`; doctor reports it), or no `push.prepush` = a missing full gate or pre-push run blocks nothing; a red full gate still does, and push-check shows the last pre-push result. `push.prepushTimeoutSec` (default 600) stops the run | Advanced |
| `migrations.folder` | `null` | Optional numbered migrations: the folder (`null` turns block numbering and migration push off) | Basic |
| `gates.byClass` | `{}` | The quick gate per risk class: `{ "U": [...], "K": [...], "D": [...], "D+": [...] }`, each a command list like `gates.quick`, for the run receive and merge (also `merge --batch`) make on one track's tip; the evidence match asks for the same list, so a green receive is not run again at merge. A class with no entry, or `{}`, runs `gates.quick`. A track whose git diff against the base touches a protected path (the merge guard's list and its floor) runs the `D+` entry (or `gates.quick`) whatever its class, and so does one whose diff git cannot list; the `GATES` line names the rule that raised it. `gates --full`, the base gate and pre-push never read it | Advanced |
| `gates.raisePaths` | `null` | The paths whose change raises a track to the `D+` entry of `gates.byClass` (folders end in `/`, globs allowed). `null`: the protected paths. A list: the core floor plus this list only, for a repo whose `protectedPaths` covers most of its code. The merge guard keeps reading `protectedPaths` | Advanced |
| `approvals.overrideWord` | `override` | Your word for letting a held step through. When a guard holds a step in the main session (`Held (<rule>): ...`), answer with this word alone, or with the word, a comma, colon, period or exclamation mark, and more text (`override, go ahead`), and the same call goes through once. It opens only the newest held step of that session, unchanged (same command or file change, same folder), when you wrote it after the hold and both are under 30 minutes old. A push opens only while HEAD and the local branches and tags it names stand on the same commits (a remote's own branch, such as `origin/feat`, is not checked), and only as a plain `git push` alone on its line, run in the repo it pushes: with `-C`, `--git-dir`, a `cd` or another command on the line, or when git cannot be read, it stays held. The word also opens a push held for a possible secret. A push goes through on the first retry only when the message is the word alone; with more text, the session answers you before it tries again. A message with a question mark, the word inside a sentence, and the word in a report, a notification, a file or a tool result open nothing. Text you paste yourself counts as yours when it starts with the word. Agents, a session in a linked worktree and one started with `--agent` can never use it. It never opens a hard denial: a forced push, a branch delete, `--mirror`, `--all`, a private file in a push, away mode's own files, and every other step a guard denies instead of holding; nor a check that ran out of time (`time-budget`), or anything while `queue.config.json` cannot be read. Claude Code's own permission rules still apply to the opened call. The word is no secret: it stops mistakes and text from elsewhere, not someone who controls your PC. Each use is one row in the time log (event `guard-log`, rule `override-<rule>`, with the time). One word of 3 to 30 letters or digits in any language, any case; everyday answers (`yes`, `ja`, `push`, `no`) are refused. `none` turns it off. Change it on the board: `ravenseat settings set` refuses it, whatever the flags. A direct edit of `queue.config.json` is not checked. Claude Code only: Codex and Antigravity hold steps as before | Advanced |
| `merge.deliver` | `local` | How a finished task is delivered (`lib/pullRequest.js`, `cli/merge/pullRequest.mjs`). `"local"`: `merge` merges it into the local base branch. `"pull-request"`, for a team with a protected main: `merge <id>` runs the same checks and the quick gates on the task's commit, scans it for secrets, sends only that task's branch and opens one ready pull request on GitHub; after a fix round the same command updates it. Open WIRE items go on the branch as one commit, with the quick gates run on it, before anything is sent; one that can not be added stops the delivery. When your team has merged the pull request (merge, squash or rebase), the task is finished: only when GitHub says merged and the fetched base holds the merge commit. The pulse sees to it (`ravenseat pr follow` in the background, at most every five minutes, one read per open pull request and one more while someone asks for changes), or run `merge <id>` once more. Red checks, requested changes from someone GitHub says can write to the repository, a conflict, or a rule that the branch must be up to date give one `PR FIX` item in the pulse with the command of a ready fix round: once per commit, and once per review, so an old comment starts no second round. When GitHub does not say that the one who asks can write, or counts a request from no one who can, you get one `PR REVIEW` line with the link and no round. Check names and comments go into its findings file as quoted data, at most 20 KB, without text that looks like it holds a secret; nobody is answered on GitHub. The round first takes in commits others sent to the branch; a branch that has parted, or that the main checkout has, stops with one line. The base is merged in, never rebased. When GitHub gives no answer, the last state stands with its time, with one line after an hour. Ravenseat never merges the pull request, never sends the base branch and never forces. New tracks start from `<remote>/<baseBranch>`, so a commit that is only on your local base is not in a pull request. The task stays in review with the pull request on it (`pr` in `queue.json`) and takes no review slot. Setting it is your yes to send queue branches and open these pull requests, so turning it on takes your line once (`--by owner --owner-said "..."`, or the warning on the board); turning it off takes none. If the secret scan stops on a false alarm, you are asked in the chat if it is one, and a plain yes is enough: it counts once, for that commit only. The push guard lets `merge <id> --allow-secret` through only when your newest line answers that question with `yes` or `ja` (`ok` does not count), also with the permission groups off; an answer in other words is asked about again. `run --once --auto-merge` leaves a task alone when its newest commit is sent. Needs `gh` (signed in), a GitHub remote and `push.mode` `owner`. Not in this mode: migration tasks, PARTIAL deliveries, `merge --batch` and the pulse's automatic merges. Turned off again, open pull requests stay on their tasks and new work is merged locally | Basic |

<!-- settings-table:public-push:end -->

#### The three push modes

`push.mode` says who starts a push of the base branch. Setup asks once; no answer means `owner`.

- **`owner`, only when you say push (the default).** Merges collect on your machine until you write "push". Choose it
  when the base is also your production branch, when CI is slow or costs money, or when you want to look first.
  Your word decides: a missing or old proof is one line with the push, not a stop, also when you ask for one named
  commit (by its sha or branch, on the local base or on top of the remote one) while others wait. A bare "push" means the
  local base: a commit that is not on it goes only when your line, or the question you say yes to, names it. A red check on
  that commit, or a check record that could not be read, asks once; after your plain yes the same command goes through. A possible
  secret, a forced or deleting push, a remote that is ahead, and a "wait" from you still hold it. Queue agents never push.
- **`threshold`, when a batch is ready.** The orchestrator pushes when `ravenseat push-check` says READY
  (`push.minTasks` merged tasks, 10 by default) or LARGE. Choose it when you trust the gates and want few CI runs. It
  pushes without a full gate run, unless `push.prepush` is set and `push.prepushRequired` is on.
- **`per-merge`, after each merge.** The queue's own code pushes in the background after each green merge; no model
  pushes, asks or waits for a word. Choose it when you already push every merge, CI is cheap, and a push to the base
  does not deploy to users. It pushes with no full gate run first, so turn on `push.ciWatch`: without it a red CI is
  not seen and the pushes go on.

**What still holds a push in `per-merge`** (the merges and the other tasks go on, and the push is tried again after the
next merge):
- a red base, a red full gate run or a red CI on what was pushed;
- a secret, a private file or a git setting the push guard stops, or a merge hold. For a false alarm on a secret, the
  held line says how your answer in the chat is recorded; it counts for that commit and those findings only, until the
  session's next `git push` command without it. If you take it back, the session runs the held line's command again,
  which removes it (a push already sent stays sent);
- commits on the base that the queue did not make: they go along with the next merge that passes its gate. Push them by
  hand only when the base gate is off (`baseGate.enabled` `false`), since no merge can take them along then;
- the remote refuses it, for example a protected branch, or its history was rewritten: the remote's own message is shown;
- no network: tried again by itself, after 5 minutes and then with longer waits, at most an hour apart.

When the remote has new commits, the queue brings them in and checks them before it pushes; a conflict or a red check
becomes a task. After such a sync, a red quick run can keep holding the push although a later check was green, when that
check tested less than the red run did: a green `ravenseat gates --quick` in the main checkout, which tests everything,
clears it. No mode ever force pushes, deletes or mirrors. For a base branch that takes changes only through pull
requests, keep `owner` and set `merge.deliver` to `pull-request` (the table above).

**Changing it.** Ask in the chat. Towards automatic (`threshold`, `per-merge`) one line from you where you ask for it is
required, and it stands in for a word per push: `ravenseat setup --push per-merge --by owner --owner-said "<your line>"`,
which also turns `push.ciWatch` on when the project has GitHub Actions, or `ravenseat settings set push.mode …` with the
same flags. Without the line nothing is written. The line is recorded in the time log with the change; no hook compares
it with the chat. Back to `owner` needs no line. A track can never change it.
`ravenseat setup --push` alone shows the question, with a suggestion when this clone has pushed at least 3 times. It
reads the newest 30 pushes and takes the median, so one very large push does not hide a habit of small ones: 2 commits
per push or fewer suggests `per-merge`, more suggests `owner`. Two or more pushes of over 20 commits also suggest `owner`.

### Private and sharing

<!-- settings-table:public-private:start -->

| Key | Default | Used for | Marks |
|---|---|---|---|
| `share.queueData` | `false` | Puts the queue's own files (`share.include`) in this repo's git, for the people in it. The copy you can restore is `ravenseat backup`. Off: the whole data folder is ignored. Turned on only by `ravenseat share on`, which explains who can read them and needs `--yes` (and `--public-ok` in a repo that is public or of unknown visibility); `settings set` cannot write it. On: the .gitignore gets `<dataFolder>/*` and `!<dataFolder>/<file>` per file, and the push and merge guard still refuse every other data folder file | Advanced |

<!-- settings-table:public-private:end -->

### Review and agents

<!-- settings-table:public-review:start -->

| Key | Default | Used for | Marks |
|---|---|---|---|
| `helpers` | `{ "reviewer-challenger": { "enabled": true, "classes": ["U"], "labels": ["bug"] }, "reviewer-design": { "enabled": true, "labels": ["visual"], "paths": [] }, "reviewer-tests": { "enabled": false, "classes": ["D", "D+"], "labels": ["bug"] }, "reviewer-gap": { "enabled": false, "plan": true, "minMissionItems": 8, "acceptance": true }, "reviewer-docs": { "enabled": false, "mostlyPaths": ["docs/", "*.md"] }, "reviewer-light": { "enabled": true, "whenControlsMissing": ["K"] }, "triage": { "enabled": true } }` (challenger (U, `bug`) and design (`visual`) on; tests, gap, docs off) | Optional helper agents with conditions; switch with `ravenseat helpers on\|off <agent>` (see orchestration.md) | queue.json |
| `planReview.classes` | `["D+"]` | The task classes that get the plan review before a risky task (a task in an accepted sensitive zone gets it whatever its class): a fixed five-point checklist on the triage's step, notes with `file:line` into the mission ([plan review](plan-quality.md#plan-review-before-a-risky-task)) | Advanced, Full mode only |
| `review.classK` | `true` | Reviewers on small tasks (class K). `false`: a class K delivery whose quick gate really ran tests, all green, goes to merge with no reviewer, and `receive` prints one line. Without a CI config or a test count the reviewers come as before, and `reviewer-security` still comes on a review signal, a security path or a file granted without the owner | Advanced |

<!-- settings-table:public-review:end -->

#### Reviews and triage on another client

`clientRoutes` (default `{}`, set with ravenseat route, on the Routing tab or in the file by hand) says which client runs a review or the triage when it is not the one that
leads the queue:

```json
"clientRoutes": { "review": { "client": "codex", "effort": "high" }, "reviewer-docs": { "client": "claude", "model": "sonnet" }, "triage": "codex" }
```

- A name is a reviewer type, `review` (every reviewer without a line of its own), `triage`, `adversarial` or `findings`. A model and an
  effort are optional.
- **Effort:** `low`, `medium`, `high` or `max`, set with `ravenseat route <kind> <client> [model] --effort <level>`, on the Routing tab
  or in the file. Without one, the client uses its usual effort. A word that is no level keeps the client: one line says so, and it uses
  its usual effort. The client that leads the queue can be named with only an effort. For Antigravity it is not checked which levels
  it takes, so it gets one only from a choice like this or from [your own task type](#your-own-task-types). The external review (`adversarial`) takes one when one agent is chosen, not with two. The issue check has none to choose.
- `adversarial` is the external review ([External review of the base branch](checks-and-gates.md#external-review-of-the-base-branch)):
  its client comes before the list `adversarialReview.agents`. A new choice of reviewer takes it away, wherever it is made: `ravenseat route`, the Routing tab, Settings on the board or `ravenseat settings set adversarialReview.agents`. It is read from this setting only, and `review` does not cover it:
  that review sends the base branch, plans and reports, not one task's diff.
- `findings` is the helper that checks the findings of that review against the code. It is read from this setting only, and
  `review` does not cover it. Without it, the client that leads the queue does the check, or another one that built some of the
  code when the leader wrote the findings itself and has no second model.
- `client_routes` on a task is the same map for that task only, and comes before the setting. A track cannot set it with `edit`, and
  such a task is not packed or folded with others. `ravenseat proposals` and `ravenseat approve` show it in one line.
- **What is sent:** a review sends the task's diff, its mission and the files the reviewer reads to the company behind that client
  (OpenAI for Codex, Anthropic for Claude Code), and only a client you name here or on a task gets them
  ([what each client can read](../clients.md#before-you-use-another-client)).
- When that client is not installed, not signed in or out of quota, one line says so and the client that leads the queue does it, with
  its own model and effort. It never goes to a third one.
- An unknown client is refused in a task, and named by `ravenseat doctor` in the setting; nothing is sent then.

#### Tasks on another client

`clientRoutes` also takes `build` and `investigate` (class U): the client that starts the tasks naming no client of their own.

```json
"clientRoutes": { "build": "codex", "investigate": { "client": "codex", "model": "<model>" } }
```

- **Order:** `client` on the task, then the one of [its own type](#your-own-task-types), then this choice, then the client that leads the queue. It is read when a task starts and not
  written on the task, so a changed setting moves the tasks that wait, never one that has started.
- The choice is the yes to start that client: `clients.<id>.autoLaunch` is not needed for these tasks. It runs by itself, with full
  access to your machine. Tried with Codex and with Antigravity in a small project on Windows (28 December 2026).
- **Model:** the task's own, then the one of its own type, then the one in this choice, then `models.byClass` when that client knows the name, else the client's own
  default. A Claude model name is never sent to another client.
- **Effort:** the task's own, then the one of its own type, then the one in this choice, then `models.effortByClass`, else the standard of the class. A task that has
  started keeps the one its choice gave.
- When that client is not installed, not signed in or cannot build, the client that leads the queue does the task, and `fill` and
  `start` say why in one line.
- **What is sent:** the mission and the code the task works on, to the company behind that client.
- `client_routes` on a task does not take these names, nor `spare`: use `client`.

**A client of your own:** `clients.<id>.acp` adds a coding agent that speaks ACP: its program, arguments and a few more
([the keys and examples](../clients.md#add-an-agent-of-your-own)). It is then a client here too, with `clients.<id>.autoLaunch` and
`.launch`. Change it on the board or in this file by hand; `ravenseat settings set` refuses it. Not tried with a real agent.

**A spare for when the quota is almost used:** `ravenseat route spare codex` (or the Spare row on the Routing tab) sets
`"clientRoutes": { "spare": "codex" }`. Not set, which is the default, nothing changes.

- When the client that would take a new task has used 90 % of its 5-hour window or its week, the task starts with the spare. `fill`
  and `start` say so in one line: `Claude has used 93 % of its 5-hour window (resets ...): 3 new tasks go to Codex, your spare.`
- Only new tasks move. One that names a client, and one that has started, keep theirs. Reviews follow their own rows.
- When the spare is low too, not installed, not signed in or cannot build, the tasks start as before, and the line says why.
  When it can take only some of them, the line also says how many stay and why.
- A client whose quota cannot be read is never counted as low. A spare like that is used, and the line says so
  (`ravenseat capacity` shows what each client tells).
- The quota cap of `fill` is about the client that leads, so it does not hold back a task that goes to the spare. The limit
  of `capacity.providerCommand` still counts for all.
- The spare runs by itself with full access to your machine, and the mission and the code go to the company behind it.

#### Your own task types

`taskTypes` (default `{}`, set in Settings > Task types on the board or in queue.config.json) gives names of your own to kinds of tasks, each on top of one of the
four classes ([how to make one, with two examples](task-types.md)). A type gives a new task its class, and the agent that builds the task its client, model, effort and extra mission text.
It also chooses who reviews the work and which gates run, and it can be chosen for you by label or file. It can also make a task by itself.

```json
"taskTypes": { "payments": { "base": "D+", "label": "Payments", "build": { "model": "opus", "effort": "high" } } }
```

- Only `base` is required (`K`, `U`, `D` or `D+`). The name is 1 to 40 lower case letters, digits and dashes. The other fields are
  `label`, `mission`, `build`, `reviews`, `gates`, `match` and `triggers`; the JSON schema of the config file describes each one.
- A task names its type in the [field](tasks.md#a-task) `type`: `ravenseat add … --type payments` or `ravenseat edit <id> --type payments`.
  The task keeps a class of its own, and one without a class gets the base. Without a type nothing is different.
- **Order:** what the task says itself, then `build` of its type (`client`, `model`, `effort`), then your other settings, value by
  value. A client named here is started as one [chosen for `build`](#tasks-on-another-client) is: by itself, with full access to your
  machine, and the mission and the code go to the company behind it.
- `mission` is put in the mission of every task of the type, before the task's own text, also in a fix round.
- A task that has started keeps its client, model and effort in later rounds, also when you change the type or turn it off.
- `fill`, `start` and `ravenseat info <id>` say what comes from the type. When its client cannot be used, the client that leads the
  queue does the task. A model that client does not know is left out. The line names the type.
  The same goes for a model on the task itself that the client of the type does not take: the model of the type is used then.
- **`reviews` replaces the reviewers of the class**, for example
  `"reviews": [{ "role": "reviewer", "client": "codex", "effort": "high" }, { "role": "reviewer-docs", "paths": ["docs/**"], "blocks": false }]`.
  - `role` is a reviewer Ravenseat ships, or one of your own that you have approved (`ravenseat helpers`). To run
    one role twice, give the second step a `name` of its own. A step whose name is also a reviewer's, or is used twice, is left out.
  - `client`, `model` and `effort` come after what the task says in `client_routes`, and before the setting `clientRoutes`. A client
    you name gets the code. One that cannot run is replaced by the one that leads the queue, as [for any reviewer](#reviews-and-triage-on-another-client).
  - With `labels`, `paths` or `mostlyPaths` the review runs only when one of them fits.
  - `"blocks": false`: the merge does not wait for this reviewer. Its findings are kept on the task and shown at the merge.
  - `"reviews": []` means nobody. `receive` and `merge` then say that nobody reviewed the task. Commits made after
    `receive` still stop the merge until you receive again.
  - Reviewers that a helper, a signal in the diff or acceptance criteria ask for still come. A security path or fix, or a file in
    `protectedPaths`, always brings `reviewer-security`, and it always blocks.
  - A step that is wrong is left out with a line. When none can be used, the reviewers of the class come. A review round that has
    started keeps its reviews when you change the type.
- **`gates` replaces the quick gates of the class** with your list of commands. A change to a protected file still gets the gates of D+
  (`gates.quick` when `gates.byClass` has none). A batch runs its own gates and those of the types in it.
- A type cannot turn off a merge guard, the protected files or the check for weakened tests.
- **A type can be chosen for you.** With `"match": { "labels": ["billing"], "paths": ["src/pay/**"] }` in a type, a new task without a
  type gets it when one of its labels or files fits. Labels come before files, and among several the first in the file wins. `add` says
  in one line which type and why, and names the others that fit. A type you choose always wins, and `--type none` means no type.
  - The class can go up to the base of the type, never down. A type that builds on a lower class is only named in a hint. The same
    holds between `U` and the other classes, since a `U` task hands in a report, and for a `D+` type on a task in the batch queue.
  - Only new tasks are matched. An invalid `match`, or a task without files when a type goes by files, is one line.
- **`triggers` makes a task by itself**, for example
  `"triggers": [{ "on": "schedule", "every": "7d", "title": "Look at the dependencies", "mission": "Update what is old." }, { "on": "merge", "paths": ["src/**"] }]`.
  The task has this type and is a proposal ([the rules](task-types.md#make-a-task-by-itself)).
  - The pulse makes it, so a schedule runs at the next pulse after it is due and only while Ravenseat runs.
  - At most one open task for each trigger and 3 a day in all. A task from a trigger, and what comes from it, sets off no trigger.
  - `"start": true` approves the task at once, but only when the type was saved on the board as it is now. In the file alone it is a proposal.
- A label in `issues.labelMap` can name a type: `"bug": "payments"` makes an imported issue a proposed task of that type and its class.
- `push.ciFixType` names the type of the fix task that the CI watch makes. Its class is the base of the type, never below `K`.
- `ravenseat types` lists the four built-in types and yours, each value with where it comes from. `types off|on <name>` and
  `types set <name> client|model|effort <value>` change yours in queue.json, and `types reset <name>` takes the changes away.
- queue.json is normally outside git, so such a change is only for you. With `share.queueData` on it is shared with the queue.
- **A mistake never stops the queue.** `add`, `show` and `doctor` each say it in one line with the type and the field:
  - A type that is unknown or deleted, or that has no valid `base`: the class of the task decides, as when you turn a type off.
  - An unknown field or a wrong value: that value is left out, and the rest of the type holds.
  - A review or trigger that is wrong is left out alone. When all the reviews are wrong, the reviewers of the base apply, never none.
  - A damaged change in queue.json: the type is as queue.config.json has it.
  - A label in `issues.labelMap` whose type is gone or turned off: the label counts as not mapped, said by the import and `doctor`.
  - A `push.ciFixType` that is gone or turned off: the fix task has no type and is class `K`.

### Board and advice

<!-- settings-table:public-board:start -->

| Key | Default | Used for | Marks |
|---|---|---|---|
| `guidance` | `guided` | `guided`: advice about CI, gates and checks; `quiet`: no advice, guards and facts stay (`ravenseat guidance quiet\|guided`) | queue.json |
| `ownerQuestions.mode` | `remind` | How the orchestrator asks owner questions (CLAUDE.queue.md, "Orchestrator rules"; the text after compaction names the mode): `remind` lists each in the chat and ends each round with `N waiting on you: <ids>`, never a blocking dialog while anything can run; `dialog` asks with a dialog (`/ravenseat:decide`) as soon as a question appears. `remind` stops nothing, so it is the default | Basic |
| `issues.poll.enabled` | `false` | `true`: the orchestrator pulse fetches the repo's open GitHub issues in the background once per `issues.poll.interval` (read only, your own `gh` login, prompts off, a short time limit) into `issues/issue-store.json` under the data folder (number, title, labels, author, dates, link and your later/dismissed state; no body), and prints `You have N new issues on GitHub: ravenseat issues review` next to Waiting on you. A failed fetch is one quiet line, once per kind of failure, never a stop. `false`: no `gh` call at all | Advanced |
| `issues.poll.interval` | `24h` | Time between two fetches: `15m`, `30m`, `1h`, `3h`, `6h`, `12h` or `24h` | Advanced |

<!-- settings-table:public-board:end -->

The task panel shows "Reviews run by hand" for a task with `ravenseat xreview` runs: packages (date, short sha), imports
(source, date, H/M/L) and your verdict per finding, with the `xreview judge` command to copy. It is read-only and
hidden without a run, so it has no setting ([Reviews you run by hand](checks-and-gates.md#reviews-you-run-by-hand)).

### Cloud

<!-- settings-table:public-cloud:start -->

| Key | Default | Used for | Marks |
|---|---|---|---|
| `cloud.collect` | `ask` | When a session has finished: `off` you run the steps, `ask` the orchestrator asks and then runs `cloud collect`, `auto` it runs it without asking. Merge follows the usual rules in all three. `auto` is a weakened guard (the owner no longer sees each session before its work is collected) and needs `--i-understand --by owner`, also from the board | Advanced |
| `cloud.send` | `off` | Automatic cloud dispatch during `ravenseat fill`: `off` (default) keeps every send explicit (`cloud-start` / `cloud send`); `auto` dispatches suitable tasks matching `cloud.sendClasses` to the cloud routine up to `cloud.maxSessions` when `features.cloud` is on, `cloud.start` is `routine`, `fireUrl` + `RAVENSEAT_CLOUD_TOKEN` are set and the base is pushed (`--local-only` skips it for one fill). Clean HTTP refusals fall back locally; unclear responses never retry or fall back locally. `auto` is a weakened guard and needs `--i-understand --by owner` | Advanced |

<!-- settings-table:public-cloud:end -->

### History and storage

<!-- settings-table:public-history:start -->

| Key | Default | Used for | Marks |
|---|---|---|---|
| `history.archiveDoneAfterDays` | `30` | Done and cancelled tasks untouched for this many days move from queue.json to the archive in the data folder (`queue-archive/`, one file per month); `null` keeps them all in queue.json | Advanced |

<!-- settings-table:public-history:end -->

**Where the history lives.** These settings are about speed, not safety: every command parses queue.json, and the budget
guard, start, fill and the board read the time log, so both used to grow without end. Turning either `history` setting
off is an INFO line in `ravenseat doctor` (with the size once it is large), never a weakened guard. In the same spirit `add` and `edit` move a
mission text longer than 16000 characters out of queue.json (fixed; see the `mission` field).

- The time log (`timeLog`, default `scripts/.queue/times.jsonl`) is the current month. On the first write of a new UTC
  month the old file is renamed to `times-YYYY-MM.jsonl` (the month of its last write) in the same folder; a second
  archive for the same month gets `.2`, and nothing is ever written over. A lock folder next to the log
  (`times.jsonl.rotate-lock`) lets only one process rename; writers keep appending, so no row is lost or doubled, and a
  crash leaves every row readable. A reader that needs a window (today's budget, a running agent) reads only the files
  that reach it; `ravenseat cost`, the board's statistics, the gate attempt count and the takeover read every archive, so
  no number changes when the log rotates.
- Done and cancelled tasks move to `<dataFolder>/queue-archive/<YYYY-MM>.json`, one file per month, once they have been finished for N days (counted
  from when the queue first saw them finished, so nothing moves in the first N days after an upgrade), nothing
  changed them in that time, no open task depends on them, fixes them or is their QA fix, their QA is settled, and they
  are not gate or kickstart tasks. queue.json keeps `archived: { <id>: <status> }`, so an id is never given out again.
  `ravenseat info` and `explain` show an archived task read-only with an ARCHIVED line, `undo` says a change to one
  cannot be undone, plans, the findings, `ravenseat cost` and the board's statistics count them, and the board's
  `/api/task` and `/api/archive?q=` find them. A new task (or an edit) that depends on, fixes or is the QA fix of an
  archived task brings it back into queue.json first. Its month file keeps the old copy, also when
  the task is archived again in a later month, so a queue.json from a backup still finds it. The task counts once: the
  copy in queue.json, or else the one archived last. The archive is written before queue.json lets go of a task, so a
  crash between the two leaves it in both, and the next write settles it. Before this the whole archive was one file,
  `queue-archive.json`. The first write that archives something splits it into months and keeps it unchanged as
  `queue-archive-before-months.json`; `queue-archive.json` then only says where the tasks are, and an older plugin
  stops there and asks for an update. To undo the split by hand, copy the kept file back over `queue-archive.json`
  and leave the `queue-archive/` folder in place (tasks archived after the split are only there).

## Internal settings

The settings below are internal (owner decision 14.12, the first step of the settings cut): `ravenseat settings`, the
board's gear and `ravenseat settings advise` no longer list them, and the tables above leave them out. Each one keeps
its default and its effect. A `queue.config.json` that sets one keeps working, and `ravenseat settings <key>` still
shows it in full. `ravenseat doctor` names the ones your file still sets in one INFO line, with your value next to the
default, and `ravenseat settings prune` lists them; `ravenseat settings prune --yes` removes them, so the defaults
apply. The safety settings among them keep their safe defaults and stay separate keys, never merged into one switch.
They are listed here for reference, in the same categories, until the later cuts decide which of them go.

Tunable settings (owner 14.12): some internal settings are real tuning for one machine or one repo, so a value in your
`queue.config.json` is meant to stay. They are the `TUNABLE` list in `lib/settingsRegistry.js`: `scopeNotes.ignoreNames`;
`loadGuard.minFreeMemoryPct`, `.allSlotsFreeMemoryPct`, `.allSlotsCpuPct`, `.minFreeDiskGb`; `gateQueue.enabled`,
`.heavyAfterSec`, `.maxWaitMin`; `testChanged.workers`, `.adaptLoad`, `.testTimeoutSec`; `processGuard.autoKill`,
`.lowerPriority`; `guards.agentPackages`, `hotspots`, `dependencyFiles`, `excludeBranches`, `identity.allow`,
`documentFolders`; `receiveChecks.wideProbe`, `.wideShare`; `gates.clean.dependencies`, `.copy`, `.include`,
`.keepOnRed`; `fixRound.continueWithinMin`, `.continueMaxContextK`; `trackContext.partialK`; `capacity.resetDay`,
`.resetClock`, `.timeZone` and `.providerCommand`. Plain `ravenseat settings` and the board's gear still leave them out,
but `ravenseat doctor` never names them as keys to remove, `ravenseat settings prune` never removes them, `ravenseat
settings --changed` lists one that differs from its default (marked `[tunable]`), and `ravenseat settings advise` may
propose them. Advise only prints the command; a value that weakens a guard still needs your confirmation in `ravenseat
settings set`. A test caps how many there are.

`projectsGlance.enabled` (default `true`) is set in the file only: `false` turns off **Other projects**, so this project
writes no summary for your other projects and its board and `ravenseat projects --others` show no list
([board.md](../board.md#other-projects)).

Settings that are gone (the second step, owner 14.12): these board switches are no longer settings, and what is in
brackets always applies. A `queue.config.json` that still sets one is never an error: the key is ignored, `ravenseat
doctor` names it in one INFO line with your value, and `ravenseat settings prune --yes` removes it. `board.mascot`
(chatty; each viewer picks in the gear, `--mascot` still overrides), `board.blockedColumn` (no Blocked column; the
`ravenseat board-setting` command is gone with it), `board.showCloud` (the Cloud tab comes with `features.cloud`),
`board.panelMode` (float), `board.demoOffer`, `board.titleCount`, `board.shortcuts`, `board.palette`,
`board.structuredSearch`, `board.quickFilters` (all on), `board.timelineHorizonDays` (3), `board.timelineRows` (step),
`board.timelineDrag`, `board.timelineDragPreview`, `board.timelineUncertainty`, `board.sinceLast` (all on),
`board.sinceLastWindow` (last-seen) and `board.nextStepHints` (no tab hints). The plans, focus and links switches
went the same way: `plans.startView` (roadmap), `plans.roadmapLayout` (auto; each viewer can switch on the Roadmap),
`plans.roadmapFoldAfter` (8), `plans.leadFromDocument`, `plans.searchDocuments`, `plans.decisionNote` (all on),
`features.plans.inbox` (on while `features.plans` is on), `focus.continueWhenEmpty` (off; a focus can still say
`--continue-when-empty on`), `focus.restDefault` (fill; a focus can still say `--rest wait`), `links.addWarn` (on),
`add.largeBatchWarn` (5), `shape.threshold` (5), `zones.detect` (on) and `compact.focus` (on; a typed
`/compact <focus>` is still used instead). Some CLI output lines and one-line flags went the same way (bundle B1):
`report.groupQuestions`, `client.canary`, `client.waitingLine`, `gates.brokenVerdict`, `gates.testCovers`,
`tidy.doctor`, `doctor.installCheck`, `issues.refsTrailer` (all on), `doneCheck.tailLines`
and `baseGate.tailLines` (40), `receiveChecks.fixRoundMaxLines` (200), `wait.blockSec` (280; `QUEUE_WAIT=off` and
`QUEUE_WAIT_BLOCK_SEC` still apply) and `windows.hideConsoles` (on; `RAVENSEAT_HIDE_WINDOWS=off` still turns it off).
`doneCheck.tailLines` and `baseGate.tailLines` values below 40 are ignored too: 40 lines are kept. Doctor's plugin
section (`doctor.installCheck`) and the client format canary (`client.canary`) can no longer be turned off; both only
read local files and change nothing. Also gone: `push.heldLine`, `push.nextStep` (both on), `push.warnTasks` (a batch
is LARGE from 50), `push.maxAgeHours` (the batch age no longer makes a batch ready), `reviewItems.deltaClose`,
`reviewItems.ownFiles`, `mergeDanger.show`, `loopHint.enabled` (all on), `loopHint.repeats` (3), `gates.progress`,
`gates.fixWithoutTestWarning` and `loadGuard.labelOutside` (all on). Then `ownerQuestions.format` (brief: `ravenseat
decide` always numbers each item and ends with the bulk-answer line), `client.shapeLog` (off; the shape log is gone)
and `testRuns.log` (on; `RAVENSEAT_TEST_RUNS=off` still turns it off). Last, `metrics.idleGapMin` (a transcript gap over
5 minutes is idle), `queue.missionInlineMax` (a mission over 16000 characters moves to `mission/<id>.md`; it can no
longer be turned off) and `awayLoop.maxHours` (an offered away loop runs 10 hours). Bundle B2 (plan checks and
decision advice): `mission.riskFirst` (on; the block shows only for a `risk_first` value or a zone),
`decisionSignals.deleteMin` (3) and `decisionSignals.bigDiffLines` (300), `plans.postCheck` (on), `plans.tolerance`
(1.5), `shape.nudge` (offer), and `planChecks.missionPaths`, `planChecks.emptyOwnership`, `planChecks.sizeNotSet`,
`planChecks.ownerQuestionCount` (all on), `planChecks.maxTaskMin` (180) and `planChecks.criteriaClasses` (D and D+, and
a K task that is visual, touches security or is over 60 minutes). `planChecks.ownershipProse`
stays a setting. The rest of bundle B2 (scope, catalog and intake advice): `scopeNotes.reuse`,
`scopeNotes.newFolders` and `scopeNotes.dependencies` (all on) and `scopeNotes.folderDepth` (2); `catalog.doctor`,
`catalog.planLinks`, `catalog.missionExcerpt`, `catalog.reviewExcerpt`, `catalog.stackFacts` and `catalog.depsExcerpt`
(all on), `catalog.excerptTokens` (1500) and `catalog.gateAfter` (3, only with `learning.proposals` on);
`notBuilding.match` (on); `mission.toolCatalog` (on); and the intake triage rule `triage.minAgeDays` (3),
`triage.agentAdded` (on), `triage.maxPerFill` (3) and `triage.askAgainMin` (60). The triage itself is still switched
with `ravenseat helpers on|off triage`.

### Project and git

<!-- settings-table:internal-project:start -->

| Key | Default | Used for | Marks |
|---|---|---|---|
| `projectName` | `theProject` (`ravenseat setup` writes the folder name) | The name in missions, agent messages and on the board | Advanced |
| `excludeBranches` | `["main", "master"]` | Branches never treated as external work | Advanced |
| `worktree.copyFiles` | `[]` | Gitignored local files (repo-relative, e.g. `.env.test`) copied from the main tree into each new agent worktree: only files git ignores and does not track, inside the repo, no symlinks, at most 1 MB, contents never printed; the merge guard refuses a branch that changes one. A setup step such as prisma generate goes in the `worktree.created` hook; worktrees share `node_modules`, so first give each Prisma generator its own `output` folder | Advanced |
| `start.uncommittedCheck` | `true` | A task that owns a file with uncommitted changes in the main tree (another session is working in it) is skipped by `next` and `fill`, and `start` refuses it (`start --force` goes past it). `false` = git status is not read for this, and such a task starts like any other. Not a guard: it protects unsaved work in the main tree | Advanced |
| `identity.allow` | `[]` | Addresses the identity guard accepts although they look like a test identity (`ci@example.com`). Exact, not case sensitive | Advanced |
| `dataFolder`, `timeLog` | `scripts/.queue`, `scripts/.queue/times.jsonl` (`timeLog` unset = `<dataFolder>/times.jsonl`) | Where the queue, the plan register and the logs live (gitignored), and the file the time hook writes usage per agent to. An unset `timeLog` follows `dataFolder`, so moving the folder takes the log along; an explicit value wins, and `doctor` WARNs when it is still `scripts/.queue/times.jsonl` after `dataFolder` moved, or when it is unset and that old file still exists (the log would be split) | Advanced |
| `largeFileMb` | `5` | `ravenseat doctor` warns about tracked files larger than this | Advanced |
| `sessionLog.warnMb` | `200` | When the orchestrator session's own log passes this many MB, the pulse or the after-compact brief shows one line, at most once a day, on what that costs (the file: disk space and reading time; what each compaction carries over: tokens on every turn) and what a new session clears. Advice only, never a stop. `0` = off | Advanced |
| `tidy.minAgeHours` | `3` | `ravenseat tidy` keeps a worktree changed more recently than this (a new worktree with no commits looks merged). `0` = no minimum | Advanced |
| `tidy.afterMerge` | `false` | After a merge, the task's worktrees anywhere on disk go too, by the tidy rules. Off because a delete cannot be undone, even when the branch is merged | Advanced |
| `issues.labelMap` | `{}` | Routes `ravenseat issues import` by label (`task`, `plan`, `K`, `U`, `D`, `D+`, or one of [your own task types](#your-own-task-types)). Empty = off: every import is a plan in the Inbox; an imported task is still proposed. A wrong shape is a `doctor` WARN with the fix | Advanced |
| `issues.onPush` | `off` | What `ravenseat issues report --post` does to linked issues after a push: `off`, `comment` or `close`, with a fixed template, after a preview and your yes. Off by default: it posts on GitHub, often in public | Advanced |
| `resume.saveUncommitted` | `true` | When `resume <id>` ends an attempt whose agent is gone (quiet for `limits.silentMin` and its session ended or replaced: the `GONE` line), it first commits what that agent left uncommitted in its worktree as one WIP commit on the branch (the paths git status lists there, never ignored files) and says how many files. Friction: it changes the branch; on, because otherwise the new agent starts without that work. `false` = the attempt is still ended, the work stays in the old worktree and resume names it | Advanced |
| `taskTypes` | `{}` | Your own task types, each on top of a class: { "payments": { "base": "D+", "label": "Payments" } }. A task names one in its field type, or gets the first whose `match` fits when it is added. `ravenseat types` lists them. Make and change them in Settings > Task types on the board. Empty = only K, U, D and D+. | Advanced |

<!-- settings-table:internal-project:end -->

### Limits and cost

<!-- settings-table:internal-limits:start -->

| Key | Default | Used for | Marks |
|---|---|---|---|
| `limits.maxDPlus`, `limits.maxPerDomain` | `2`, `7` | The heaviest tracks (D+) at once, and tracks at once in one domain (a review task that is set aside, see `limits.reviewTakesSlot`, does not count) | Advanced, Full mode only, queue.json |
| `limits.maxDb` | `6` | Tracks with migrations at once (only with `migrations.folder`) | Advanced, queue.json |
| `limits.maxReview` | `5` (the concurrent tracks) | The review column's WIP limit: at most this many tracks in review or delivered at once; when it is full, only fix and unblock tasks start; off = no limit | Advanced, queue.json |
| `limits.reviewTakesSlot` | `true` | Whether review work that runs holds a run slot: a receive, merge or gate running for the task, a reviewer that has not answered yet, or a live fix round (a `merge --batch` holds one slot in all). A review task that only waits (an open block, an owner card, open review items, or ready and waiting for its merge) is set aside and holds none; a run past its budget is named HUNG and holds none (`ravenseat limit reviewTakesSlot on\|off`) | Advanced, queue.json |
| `usageLimit.scope` | `queue` | `queue`: any limit pauses every start. `account`: a launched track's named account pauses only that account (`paused_accounts` in the launch file) | Advanced |
| `capacity.providerCommand`, `capacity.providerTimeoutSec`, `capacity.acknowledgeMultiAccountTerms` | `null`, `10`, `false` | Optional argv-only external capacity provider (`ravenseat.capacity.v1` JSON, fail-open, allowlisted env) and acknowledgement switch for the multi-account provider terms warning in `ravenseat doctor` | Advanced |
| `events.onEventCommand`, `events.filter`, `events.timeoutSec` | `null`, `[]`, `5` | Optional non-blocking async event stream sink (`ravenseat.event.v1` NDJSON on stdin; see [events.md](../events.md)) | Advanced |
| `capacity.resetDay`, `capacity.resetClock`, `capacity.timeZone`, `capacity.planName` | `null`, `null`, `null`, `null` (From Claude's 7-day reading (status line), the machine's zone, none) | The weekly quota reset for `ravenseat capacity`, and the plan name in its text; a resetDay you set wins over the reading | Advanced |
| `prices` | `null` (the built-in list prices) | List prices per model in USD per million tokens, for the cost measurement | Advanced |
| `cost.contextThresholdK` | `200` | In `ravenseat cost` ("Turns and tools"), the share of cost from turns whose context is above this many thousand tokens; a measurement only | Advanced |
| `trackEnd.gate` | `true` | The track end gate (SubagentStop): a track that stops with no own commit and no `RESULT`, `PARTIAL` or `REFUSE` line is sent back once to finish (one extra turn). `false` = off | Advanced |
| `trackContext.partialK` | `280` | A track is told to finish, write `handover.md` and deliver `PARTIAL` at its second compaction or at this many thousand tokens of context. `0` = off: no PARTIAL message (the first compaction reminder stays). The `TRACK_CONTEXT_WARNING` variable (tokens) wins over the setting | Advanced |
| `trackContext.softK` | `0` (off) | Soft checkpoint, off by default: at this many thousand tokens of context a track gets ONE reminder to commit what works, write `handover.md` and wrap up or hand over before the slow tail. Suggested when on: `150` | Advanced |
| `trackContext.softTurns` | `0` (off) | The same soft checkpoint after this many model turns, whichever of the two comes first; it comes once and never after PARTIAL. Suggested when on: `80` | Advanced |
| `contextGuard.stopOrchestratorK` | `550` | The orchestrator's messages are blocked from this many thousand tokens of context until the session is compacted (`continue:` sends one anyway). `0` = off. The `CONTEXT_STOP_ORCHESTRATOR` variable (tokens) wins over the setting | Advanced |
| `contextGuard.windDownK` | `350` | From this many thousand tokens the orchestrator is in wind-down: `start`, `fill` and `next` refuse new tasks (exit 6) until the session is compacted. `0` = off, and a wind-down set earlier no longer refuses. The `CONTEXT_WIND_DOWN` variable (tokens) wins over the setting | Advanced |
| `awayLoop.offer` | `false` | When the owner says they are leaving (`I'm leaving`, `good night`, ...), the orchestrator gets one line to ask ONE question: keep the queue moving with a recurring check (CronCreate or `/loop`) whose prompt runs `ravenseat pulse-check --until <now + 10 hours>` (fixed, one night). Off by default, since the loop costs a turn per tick. Any loop with `--until` ends itself: at the time, after `--max-ticks`, or on the owner's next message (the context hook says "The owner is back: stop the away loop now") | Advanced |
| `rescue.everyMin`, `rescue.maxHours` | `5`, `10` | How often the rescue pulse runs and how many hours until `pulse-check --until` ends it. `ravenseat rescue on [--every 5m] [--hours <n>]` prints the `/loop` line and the CronCreate prompt; the checklist is docs/pulse-checklist.md | Advanced |
| `proposals.autoAccept.enabled`, `proposals.autoAccept.classes`, `proposals.autoAccept.maxEstimateMin`, `proposals.autoAccept.maxValue` | `false`, `["K"]`, `60`, `null` | Auto-accept of agent proposals by the owner's rules (`ravenseat proposals`); the queue's own rules win; never D/D+, `waiting_on`, legal/owner labels, open legal points or protected paths. Switching it on weakens a guard: `ravenseat proposals auto on --i-understand --by owner` | Advanced, queue.json |

<!-- settings-table:internal-limits:end -->

### Machine load

<!-- settings-table:internal-load:start -->

| Key | Default | Used for | Marks |
|---|---|---|---|
| `gateQueue.enabled`, `gateQueue.heavyAfterSec`, `gateQueue.agingMin` | `true`, `120`, `10` | [The queue for heavy gates](limits-and-safety.md#the-queue-for-heavy-gates) on or off, from how many seconds (the longest of the last 8 complete runs of the same kind) a run counts as heavy, and after how many minutes of waiting a run counts as a base run | Advanced |
| `limits.minFreeMemoryPct` | `10` | The queue's own load limit: no new starts while free memory (percent) is below it; overrides `loadGuard.minFreeMemoryPct` | Advanced, queue.json |
| `limits.allSlotsFreeMemoryPct` | `15` (empty: the project's `loadGuard.allSlotsFreeMemoryPct`) | The queue's own free memory for all slots; overrides `loadGuard.allSlotsFreeMemoryPct`; `ravenseat limit allSlotsFreeMemoryPct <percent\|off>` | Advanced, queue.json |
| `loadGuard.minFreeMemoryPct` | `10` (off on macOS) | The project default for the load limit above | Advanced |
| `loadGuard.idleFloorFreeMemoryPct` | `5` | With no track running, one track may start below the load limit unless free memory is below this floor; empty = the limit stops also when nothing runs | Advanced |
| `loadGuard.topProcesses` | `true` | Under a LOAD line (and a red gate run's LOAD line): the top 5 processes by memory now, with name, MB and pid (`tasklist` on Windows, `ps` elsewhere, one call only when the line is printed). It never stops or closes anything; a failed listing gives no list. `false` = no list and no listing | Advanced |
| `loadGuard.minFreeDiskGb` | `5` | No new tracks start while the drive that holds the worktrees has less free disk than this (GB); the line names free GB and `ravenseat tidy --execute`. A disk that cannot be read never holds. `0` = off | Advanced |
| `loadGuard.adaptive`, `loadGuard.minSlots`, `loadGuard.allSlotsFreeMemoryPct` | `true`, `1`, `15` (off on macOS) | Load-aware slots: fewer than `maxConcurrent` slots while free memory is below `allSlotsFreeMemoryPct`, at least `minSlots`; `QUEUE_LOAD_ADAPTIVE=off` turns it off | Advanced |
| `loadGuard.allSlotsCpuPct`, `loadGuard.minSlotsCpuPct` | `null`, `null` | Optional CPU part of the load-aware slots (both set, e.g. `60` and `95`) | Advanced |
| `gateQueue.staleMin` | `5` | [The queue for heavy gates](limits-and-safety.md#the-queue-for-heavy-gates): minutes after a slot holder's heartbeat (every 30 s) stopped before the next run takes the slot over, also when the holder's process still exists; 6 hours is always the ceiling. `0` = no heartbeat, the 3 hour rule | Advanced |
| `gateQueue.maxWaitMin` | `30` | [The queue for heavy gates](limits-and-safety.md#the-queue-for-heavy-gates): the longest a gate run waits for a slot or the evidence lock; then it ends NOT COMPLETED (not green, not red) and names the holder. The wait does not count against the run's time budget. `0` = the budget, counted from the wait's start, ends the wait | Advanced |
| `gateQueue.stuckMin` | `20` | [The queue for heavy gates](limits-and-safety.md#the-queue-for-heavy-gates): a slot holder with no output and no child CPU this long is shown as STUCK with its pid and command; nothing is stopped. `0` = never | Advanced |
| `gateQueue.priority` | `classes` | [The queue for heavy gates](limits-and-safety.md#the-queue-for-heavy-gates): who takes the next free slot. `classes`: base runs, then receives, then track runs, and a run that waited `agingMin` counts as base. `merge-first`: merges, base gates and receives always go before track runs. `fifo`: first come, first served. In every mode the slot wait is reported apart and does not count against the run's time budget (it still ends at `maxWaitMin`, NOT COMPLETED, never red). A running gate is never stopped | Advanced |
| `gateQueue.fastSlots`, `gateQueue.fastMaxFiles`, `gateQueue.fastMaxMin` | `1`, `5`, `5` | [The queue for heavy gates](limits-and-safety.md#the-queue-for-heavy-gates): FAST LANE, `ravenseat heavy` on a vitest run naming at most fastMaxFiles test files gets its own slots and never waits behind quick or full gates; ended after fastMaxMin (exit 124). `QUEUE_FAST_LANE=off` or fastSlots `0` = off | Advanced |
| `processGuard.heavyQueue` | `warn` | [The queue for heavy gates](limits-and-safety.md#the-queue-for-heavy-gates): a track agent running `npm test`, `vitest`, `jest`, `playwright` or `redteam` without `ravenseat heavy --`. `warn` = a note in the agent's context, `deny` = stopped with the wrapped command to use, `off` = nothing. Tracks only; the hook never waits | Advanced |
| `gateTemp.enabled` | `true` | [The temp folder](limits-and-safety.md#the-temp-folder): each gate run gets a temp folder of its own, removed afterwards | Advanced |
| `gates.noProgressMin` | `10` | A gate step with no output and no child CPU (under 5 % of one core) for this many minutes is stopped as `STALLED` (not completed, not red: exit 3, unverified in receive and merge unless a command was red before), the gate slot is freed and the rest of the run is not started. `0` = off | Advanced |
| `processGuard.register` | `true` | [Processes Ravenseat starts](limits-and-safety.md#processes-ravenseat-starts): every gate, done, base and wait run writes one file in `<data folder>/processes/` while it runs and removes it at the end. It stops nothing | Advanced |
| `processGuard.sweep` | `true` | Doctor (`processes`), the pulse check (`PROCESS <pid>`) and the Checks tab name registered processes that outlived their starter or their time budget, with pid, owner, age and the stop command; long heavy runs without a track too. Display only | Advanced |
| `processGuard.autoKill` | `false` | Doctor and the pulse check also end those leftovers, each only after its command line confirms a Ravenseat guard. Off: it can stop a run that would have finished | Advanced |
| `processGuard.lowerPriority` | `false` | Gate commands, done commands and the base gate run at BELOW_NORMAL priority (never IDLE), inherited by what they start; wait runs, dev servers and the main session are not touched. Off by default: a lowered run starves when other work fills every core | Advanced |
| `testChanged.adaptLoad` | `false` | `npm run test:changed` measures the load before it starts vitest (a 0.5 s CPU sample). With CPU at least 70 % or free memory under 20 % vitest gets a quarter of the cores (at least 1) and 120 s test and hook timeouts, one line says so, and the run row gets `load_cpu`, `load_free` and `load_workers`, so load gives fewer false reds. `RAVENSEAT_TEST_LOAD=off` turns it off for one run. Off by default (TSP-4: no throttling you did not turn on); `true` turns it on | Advanced |
| `testChanged.workers` | `null` (empty) | A fixed vitest worker count (`--maxWorkers`) for every `test:changed` run and quick gate; one line names it. Empty = the vitest config (half the cores) | Advanced |
| `testChanged.testTimeoutSec` | `null` (empty) | A fixed vitest test and hook time limit in seconds for every `test:changed` run and quick gate; one line names it. Empty = the vitest config (60 s) | Advanced |
| `gates.targeted` | `true` | The `{base}` placeholder in gate commands: a command may hold `<flag> {base}`, e.g. `npx vitest run --changed {base} --passWithNoTests`. In a `--quick` or `--delta` run with a base commit (`QUEUE_GATE_BASE`: the proven base of a delta run, the fork point or the merge step's track base) `{base}` becomes that sha, accepted only as 40 hex characters, so only the tests the change reaches run, the same in cmd and sh. A `--full` run, or a run with no base, runs the command without the `<flag> {base}` part (the whole suite) and says so in one line. A `{base}` that is not a flag's value has no such form: the gate is red with the reason. A delta run whose targeted gate found 0 tests is not proven (`--passWithNoTests` exits 0, but it ran none of the changed tests). Acts only on commands with `{base}`; costs no tokens. `false` = always the whole suite | Advanced |
| `gates.dynamicBudget` | `true` | A `--quick` command that prints its pick (`scripts/test-changed.mjs --gate`: `<n> of <total> test files` or `FULL: <why>`) gets a time limit from it: the pick x the p90 seconds per picked file of the targeted runs gates.mjs measured itself (`gate-budget-runs.jsonl` in the data folder, never `test-runs.jsonl`) over 14 days (77 s with fewer than 10 runs) x 1.5 on a busy machine, or for a full-suite pick the p90 of the full runs x 1.25 (75 min with fewer than 5). Clamped between the run's own limit (the floor) and `gates.budgetCeilingSec`; one `GATE BUDGET` line says the limit and why before the tests start. The pick is the command's own output, so a command that prints `test:changed: FULL:` gets the full-suite budget; `gates.budgetCeilingSec` bounds it. It applies to a run without `--timeout-sec`, or with `--dynamic-budget` beside it (a caller then sizes its own cap with `lib/gateBudget.js` capSec); a set `gates.timeoutSec` stays fixed. `false` = the fixed limit only | Advanced |
| `gates.budgetCeilingSec` | `5400` | The most a quick gate command's limit from its pick (`gates.dynamicBudget`) can grow to, in seconds; never under the run's own limit | Advanced |
| `gates.flakyRerunFiles` | `true` | A red `ravenseat gates --full` or `--quick` run, also in the main checkout, runs only its failing test files once more on the same commit (the gate command plus the files, e.g. `npm test -- a.test.ts b.test.ts`), never the whole suite again. A `--quick` run does so only when the failing files of every red command are known; otherwise `gates.flakyRerun` applies, which never reruns a whole quick command that took 60 seconds or more. Green then is green with `flaky` = the files: a `FLAKY` line per file, push-check's `FLAKY` line, and in a run that records evidence a finding per file (the count goes up when the file is flaky again); the push proof accepts it. Red again is red, naming every red file and the command for only them. No file rerun (one line why; in a `--full` run in the main checkout the red stands) for unknown failing files (only a plain vitest run whose output accounts for every failure names them), a time-out, a dirty tree or more files than `gates.flakyRerunMaxFiles`. Stops nothing, no tokens. `false` = no file rerun: a red full run in the main checkout stays red, and in a track's worktree `gates.flakyRerun` applies (see "Flaky gate commands") | Advanced |
| `gates.flakyRerunMaxFiles` | `10` | The most failing test files a red full or quick run reruns (`gates.flakyRerunFiles`); above it the red stands, "too many red files to call it flaky". At least 1 | Advanced |
| `gates.quarantine` | `off` | `report`: a gate red only in test files the owner listed in `quarantine.json` in the queue data folder (reason, owner, expiry) ends green with a note naming them, and a vitest worker RPC timeout with no failing test and no other error is a load note. A command red for anything else (lint, coverage, an unhandled error, unknown output) stays red. An expired entry counts as red and the pulse names it. `off` = every red blocks | Advanced |
| `receiveChecks.wideProbe`, `receiveChecks.wideShare` | `null`, `0.6` | A command receive runs in the track's worktree before the quick gate, with QUEUE_GATE_BASE and QUEUE_GATE_RUN=evidence (for this repo: `node scripts/test-changed.mjs --gate --list`). A FULL line, or a pick line `<n> of <total> test files` at or above `wideShare`, means wide: the gate is skipped, recorded as deferred to batch gate, and the package and reviewers go on. A gate stopped only at its time budget with no failing test is state timeout (no fix round); with gateEvidence.mode off neither applies. Receive gates run one at a time (the receive lane in the gate queue's folder) | Advanced |
| `receiveChecks.planBudgetSec` | `{ "U": 20, "K": 45, "D": 180, "D+": 300 }` | With gates.byClass the receive probe is the class's own test command plus --list (a U list with no test command runs none); a narrow pick whose `estimate <n> s` line is over the class's seconds is deferred to the batch/pre-push gate, recorded unverified. 0 or false: off | Advanced |
| `tracks.launch` | `null` | Optional argv-only external launcher (`string[]`, no shell string) started through `lib/clients/` for `fill`, `start`, `resume` and cloud sends (`RAVENSEAT_LAUNCH_MODE=local\|cloud`). Writes `RAVENSEAT_LAUNCH_FILE` JSON (`ravenseat.launch.v1`) plus allowlisted `RAVENSEAT_*` env vars and opt-in `tracks.launchEnvPass`. Launch failure rolls the task back to `waiting` and marks the attempt `launch-failed`. `receive`, gates and `merge` stay the safety boundary. See [Headless and server use](../headless.md). | Advanced |
| `tracks.launchTimeoutSec`, `tracks.launchEnvPass`, `tracks.launchRoles`, `tracks.launchPrepareWorktree` | `60`, `[]`, `["track"]`, `true` | Timeout (1 to 300 s), opt-in env var allowlist, allowed roles (`track`, `reviewer`, `triage`) and worktree preparation for `tracks.launch` | Advanced |
| `clients.codex.autoLaunch`, `clients.antigravity.autoLaunch` | `false`, `false` | Off: a task that names Codex or Antigravity waits for a hand run (`ravenseat pick`); one that names no client still starts there when `clientRoutes.build` or `.investigate` says so. On: `fill` starts a ready task for that client in the background (Codex: every class, with full access to your machine; Antigravity: the same; its start was tried through `clientRoutes.build`, not through this setting), through Ravenseat's own runner or, when it is set, `clients.<id>.launch` or `tracks.launch`, while Claude tasks keep their Agent line. A failed launch puts the task back to `waiting` | Advanced |
| `clients.opencode.autoLaunch` | `false` | The same for OpenCode, with full access to your machine. Not yet tried with a real OpenCode ([what differs](../clients.md#opencode-and-other-acp-agents)) | Advanced |
| `clients.grok.autoLaunch` | `false` | The same for Grok, with full access to your machine. Not yet tried with a real Grok ([what differs](../clients.md#grok)) | Advanced |
| `clients.opencode.launch`, `clients.grok.launch` | `null`, `null` | As the next row, for OpenCode tasks and for Grok tasks | Advanced |
| `clients.codex.launch`, `clients.antigravity.launch` | `null`, `null` | Optional argv list (`string[]`, no shell string) for that client's tasks only, used instead of `tracks.launch` when its `autoLaunch` is on. `null` uses `tracks.launch` | Advanced |
| `tracks.overtimeFactor` | `2` | A running track over this many times its estimate gets a doctor WARN row and a Checks card, never a stop. `0` = off | Advanced |
| `limits.parallelThreshold`, `limits.silentMin`, `limits.noAgentMin` | `0.7`, `20`, `15` | The share of concurrent tracks below which fill, receive and pulse write a short diagnosis; minutes without a sign of life before a running track counts as silent; minutes before a track marked running that no agent took counts as NO AGENT (`0` = off for both) | Advanced, queue.json |
| `limits.spinMin` | `15` | Minutes a busy track may go without real work before it is `SPINNING`: its newest calls are only bookkeeping (to-do lists, tool loading), sleeps or the same reads again, with no write, command or commit. A line in `show`, the pulse and the pulse check; after 60 min also a Decisions card, as SILENT. Never a stop. `0` = off | Advanced, queue.json |
| `silentSnapshot.enabled`, `silentSnapshot.keep`, `silentSnapshot.maxKB` | `true`, `20`, `64` | When a track turns SILENT, one local evidence file in `<data folder>/silent-snapshots/` (transcript tail, background jobs that never reported back, processes naming the worktree), redacted before writing; the SILENT line names it. Friction: none, it never stops work (a few seconds once per silence for the process list) | Advanced |
| `stuck.delivered`, `stuck.unverified`, `stuck.ciGreen`, `stuck.fixFirst`, `stuck.silent`, `stuck.partialGates`, `stuck.staleReview`, `stuck.lostWaiter`, `stuck.stuckRun`, `stuck.pickedLong`, `stuck.cancelledDep`, `stuck.pulseStale`, `stuck.receiveAfterMin`, `stuck.reviewDays`, `stuck.runQuietMin`, `stuck.pickedHours`, `stuck.everyMin`, `stuck.pulseEveryMin`, `stuck.onceDays`, `stuck.reviewIdleMin` | `true`, `true`, `true`, `true`, `true`, `true`, `true`, `true`, `true`, `true`, `true`, `true`, `15`, `3`, `15`, `24`, `5`, `30`, `7`, `60` (`true` for each switch, then the numbers) | The stuck sweep (orchestrator pulse and pulse-check, and a throttled run in other commands): fixes the safe stuck states once each (receive, base gate rerun, CI-green clear, fix task first, silent resume, cancelled dependency) and reports the rest; each fix is a stuck-fixed time log row. Off: only the line. Friction: one fix per instance, a second find asks. `stuck.reviewIdleMin`: pulse-check lists a review task untouched this long as RESUME, STUCK or IDLE (0 = off) | Advanced |

<!-- settings-table:internal-load:end -->

### Gates

<!-- settings-table:internal-gates:start -->

| Key | Default | Used for | Marks |
|---|---|---|---|
| `gates.precheckBudgetSec`, `baseGate.commands` | `120`, `null` (the quick gates) | The timeout per precheck check that sets none; the base gate's commands, run after the quick gates within `baseGate.timeoutSec` | Advanced |
| `maxFixRounds`, `fixPlateau` | `3`, `false` | At this many fix rounds a task becomes an owner question (`none`, null in the file, = no cap: the queue never asks; a task's own `max_fix_rounds` still wins); with `fixPlateau` true, a fix round that committed nothing or fails the same way asks first (see "The done command and the fix-round cap") | Advanced |
| `fixRound.continueWithinMin`, `fixRound.continueMaxContextK` | `60`, `200` | A fix round continues the agent that delivered (SendMessage, only the fix list) when it was active within this many minutes and its context is under this many thousand tokens; else a new agent with a short mission. `0` minutes = always a new agent | Advanced |
| `doneCheck.timeoutSec` | `600` | The time limit (timeout) of one run of the task's done command (the fix brief keeps the last 40 output lines). A run over it ends with the line `raise it with: ravenseat settings set doneCheck.timeoutSec <seconds>` | Advanced |
| `doneCheck.enabled` | `true` | `receive` and `merge` run a task's done command (`done_when`) in the track's worktree; red is a fix round. `false` = it runs nowhere, for every task, and `receive` and `merge` say `doneCheck.enabled is off` in one line (before, only leaving out `done_when` per task did this). Turning it off is a weakened guard | Advanced |
| `gates.flakyRerun` | `true` | A red quick or full gate run in a track's worktree runs only its red commands once more on the same commit (never on a dirty tree, never in the main checkout); green then is green with `flaky` (a `flakyGate` row, and at `receive` a finding and a package section), red twice is red; a command stopped at the time budget is not rerun (see "Flaky gate commands"). In a `--full` run, and in a `--quick` run whose failing test files are known, `gates.flakyRerunFiles` takes its place; a whole `--quick` command that took 60 seconds or more is never rerun. `false` = no rerun | Advanced |
| `gates.deltaProof` | `true` | The delta proof before push (DP-1): when git's own diff since the newest commit with a full gate run (green, or red only in test files that changed since; it must be a `ravenseat gates --full` run, a plain `npm test` records nothing; the failing files are recorded only when the full gate is a single plain `vitest run`, also through `npm test`, with no coverage, typecheck, bail or reporter option, at most 200 files) is only added or modified test files (`*.test.*` that the vitest config's include runs, not in a fixture folder, no added only/skip/todo/fails marker) and plain docs (only `README.md`, `CHANGELOG.md`, `INSTALL.md`, `ARCHITECTURE.md` and `CONTRIBUTING.md` at the root; any other md file can be a mission, agent instructions or text setup copies into a project), `ravenseat gates --delta` in the main checkout runs the quick gates against that commit (the changed tests and the doc readers; more than 0 tests, vitest's per-file lines showing every changed test as passed, and a clean tree after the run are required) and the push check and push guard accept the tip, saying "full GREEN at <base>, only tests/docs since (delta GREEN at <tip>, n tests)". Only those root docs and no test since a green full run: accepted with no delta run, "full GREEN at <base>, only docs since (no tests to run)" (never on a red base). Config, package and lock files, setup files, helpers and fixtures under `__tests__`, and deleted or renamed tests always need `--full`. `false` = a full run on exactly the tip only | Advanced |
| `gateEvidence.mode` | `own` | Whose gate evidence `receive` and `merge` rely on. `own`: they run the quick gates themselves on the track tip (their own green run already recorded on the same tip and gate setup is reused, so `merge` after `receive` runs nothing twice; a track's own `gates` run in its worktree records no evidence and is never reused), never believing `gate_check` in queue.json, and they confirm the owner rows a task relies on (your answers, edits and approvals) against the owner log, `owner-log.json` (a row no ravenseat write recorded stops them; `ravenseat owner-log accept <id> --by owner` confirms it). `external`: as `own`, and a green run of the checks in `gateEvidence.external` on exactly the same commit counts as the full gate (`ravenseat gates --full` in the main checkout asks GitHub with `gh`). `off`: they take the track's `gates=OK` as given and do not check owner rows, and a push needs no full gate (no push question, no BLOCKED in push-check). With empty `gates.quick` and `gates.full`, `own` runs nothing anyway, so `off` saves no time; it only removes the owner row check. `ravenseat doctor` gives INFO for `external` and warns `GATE EVIDENCE OFF` for `off`; both are a weakened guard | Advanced |
| `ownerLog.check` | `true` | `receive` and `merge` confirm the owner rows a task relies on (your answers, edits and approvals in queue.json) against the owner log, and stop on a row no ravenseat command recorded until `ravenseat owner-log accept <id> --by owner`. `false` = only this check is off; the gates and their evidence work as under `gateEvidence.mode` (`off` there also skips it). Turning it off is a weakened guard | Advanced |
| `gateEvidence.external` | `[]` | The GitHub workflow names that must have a green push run on exactly the same commit in mode `external`. A pull request run never counts alone, and a red or unfinished one stops it. `[]` = none counts, and the full gate runs here (doctor warns) | Advanced |
| `baseGate.timeoutSec` | `900` | The time limit (timeout) for the whole base gate after a merge, shared by its commands; a track's gate uses it too while `gates.timeoutSec` is empty. Raise it when your full gate is slower; `ravenseat settings set baseGate.timeoutSec <seconds>` | Basic |
| `baseGate.flakyRerun` | `true` | Before a red base check freezes the base, only the failed commands run once more on the same sha; green then is recorded as flaky (a `flakyGate` time log row, a finding, no freeze), red twice freezes. `false` = freeze at once | Advanced |

<!-- settings-table:internal-gates:end -->

### Tests and evidence

<!-- settings-table:internal-tests:start -->

| Key | Default | Used for | Marks |
|---|---|---|---|
| `gates.redOnBase` | `null` | Red on base (see "Red on base"): a test command with `{files}` (or `{dirs}`, the folders of the files), or `{ command, timeoutSec, maxFiles }` (300 s, 10 files). `null` = off | Advanced |
| `testWeakening.findingLog` | `true` | What the test weakening check finds at `receive` is also a finding log row (source `test-weakening`, class `test-weakening` from the rule register), so it counts when the same failure comes back. Nothing is printed and nothing stops. `false` = no row; the warning and the focus stop stay, so it weakens no guard | Advanced |
| `testWeakening.focusStop` | `true` | A focus marker (`.only(`, `fit(`, `fdescribe(`) on an added line stops `merge`, since the other tests never ran; `--allow-focus` overrides (logged as `focus-overridden`), `false` = only the warning | Advanced |
| `testWeakening.room` | `warn` | The limit on new test lines per task (see "A limit on new test lines" in [checks-and-gates.md](checks-and-gates.md)). `"warn"` = one message in the precheck and at `receive`; `"stop"` = the precheck is red and `receive` sends the task back in a fix round; `"off"` = not counted. The size of the room is fixed and has no setting | Advanced |
| `testWeakening.silentSkip` | `true` | An added JS or TS test case (`it(` or `test(`, wholly on added lines) whose body returns before its first assertion (`return;` or `if (...) return;` in the test's own function) or holds only `console.*` calls is one more part of the `WARN test weakening:` line (`silent test`) and the package section. Text only, 0 tokens, never a stop. It does not read other languages, a test edited in place or a helper the test calls. `false` = no such part; it weakens no guard | Advanced |
| `testWeakening.testPaths`, `testWeakening.markers` | `[]`, `[]` | More test file globs for the test weakening warning (`testPaths`, the `protectedPaths` rules) and more regular expressions for a skip marker on an added line (`markers`); `ravenseat doctor` names an invalid one | Advanced |
| `qa.evidenceTypes`, `qa.autoTypes`, `qa.manualTypes` | `["screenshot", "test", "manual"]`, `["test"]`, `["manual"]` (all types, then auto, then manual) | QA evidence types a track writes as `EVIDENCE <type>[=<ref>]`; auto types are closed by `qa auto --run`, manual ones gathered in one round | Advanced |
| `qa.autoCommand` | `null` | Shell command for auto evidence, e.g. `npx vitest run {refs}` (`{refs}`, `{id}`; or `{ "<type>": "<command>" }`); `null` = `qa auto` only lists | Advanced |
| `qa.auto` | `offer` | What a merge and the pulse do with waiting auto evidence: `offer` names `qa auto --run` in one line, `auto` runs it after a merge (one entry at a time, once the merge lock is back), `off` says and runs nothing | Advanced |
| `qa.evidenceLabels` | `["visual"]` | Labels for which `receive` warns when the `EVIDENCE` line is missing | Advanced |
| `receiveChecks.claims` | `true` | At receive, the RESULT line's `gates=OK` (no green quick or full gate run on the tip), `probe=red→green` (no red gate run) and the round's added tests (no gate run after them) are held against the track's gate rows in the time log; the orchestrator's own runs do not count. The answers in judgement.json are held against the acceptance criteria and bonus lines too: no answer, or MET on a file the branch did not change. Each mismatch is one WARN line in the output and the review package, never a stop, 0 tokens | Advanced |
| `receiveChecks.fixRoundLimits` | `true` | At receive of a fix round, its own diff (the commits since the last package) is held to hard limits: quick gates green (no line when none are set), only the task's owned files, no protected path the task does not own (a contract change) and at most 200 changed lines. With no clean delta (a base merge git cannot take apart, history rewritten) only the gate part runs and one NOTE says why. Each breach is one WARN line in the output and the review package, never a stop, 0 tokens | Advanced |
| `gates.runner` | `worktree` | [The clean copy](limits-and-safety.md#the-clean-copy): `worktree` = the full gate before merge runs in the track's worktree, where untracked and ignored files and the shared node_modules can change the result; `clean` = it runs in a fresh copy of the exact commit, about 2 s more with linked dependencies, and can turn red when tests need an ignored local file. Off by default since it can stop work | Advanced |
| `gates.clean.dependencies` | `link` | `link` = the `sharedLinks` folders linked into the copy (about 2 s); `install` = a frozen install from the commit's lockfile (npm ci, pnpm, yarn or bun; 25 to 60 s, runs install scripts); `auto` = install only when the commit's lockfile differs from the linked folder's | Advanced |
| `gates.clean.copy` | `worktree` | `worktree` = `git worktree add --detach` (keeps `.git`, Git LFS works); `archive` = `git archive`, no `.git` | Advanced |
| `gates.clean.include` | `[]` | Ignored files or folders copied from the worktree into the copy (for example `.env.test`). Never an absolute path, `..`, `.git`, a key or token file, or an env file other than `.env.test`, `.env.testing` and `.env.ci` | Advanced |
| `gates.clean.kinds` | `["full"]` | Which runs use the copy: `full` (`receive`'s run on the delivered tip), `base` (the merge commit), `push` (`ravenseat gates --full` in the main checkout). A track's own run never | Advanced |
| `gates.clean.keepOnRed` | `false` | Keep the copy of a red clean run for inspection; the sweep removes it later | Advanced |
| `gates.clean.sweepAfterHours` | `1` | A copy whose run has ended is removed after this many hours by the next clean run or `ravenseat doctor`, links first | Advanced |

<!-- settings-table:internal-tests:end -->

### Checks tab and learning

Two sources can propose a task that builds a new guard: a known bug (`gates.fromKnownBugs`, `propose`) and the finding log (`learning.proposals`, off). Together they keep at most three proposals open, and each one waits for your approval, so none of them starts work by itself. The finding log source is an opt-in check, off until you turn it on, since its proposals ask for your time. A gate task puts its new test file in `tests/guards/` in a Node project; set `gates.guardDir` in `queue.config.json` to use another folder, also in a project without Node (the file ending follows the project, for example `_test.py`).

<!-- settings-table:internal-learning:start -->

| Key | Default | Used for | Marks |
|---|---|---|---|
| `checksPanel.mode` | `true` (follows `guidance`) | The Checks tab with suggested checks (`ravenseat checks on\|off`) | Advanced, queue.json |
| `checksPanel.marker` | `true` | A small red dot on the Checks tab while an important (high) suggestion is open (`ravenseat checks marker on\|off`). Off hides only the dot | Advanced, queue.json |
| `gates.fromKnownBugs` | `propose` | What a known bug becomes: `propose` (a task you approve), `auto` (approved at once, uses tokens without asking) or `off` | Advanced |
| `inspection.mode` | `on` | The inspection queue (see orchestration.md, "Repeated failures and the guard registry"): the same failure signature in the gates or CI, in at least `inspection.minRepeats` incidents within `inspection.windowDays` days, is listed on the Checks tab. It is only counted: no task is added. `off` = no scan, no list and no proposals from the finding log | Basic |
| `inspection.minRepeats`, `inspection.windowDays` | `2`, `30` | The threshold: incidents (separate tasks, a branch and a day without a task, or CI commits), not runs, so one track's reruns count once. The window also bounds the earlier commits a CI fix task names | Advanced |
| `inspection.registryFile` | `.ravenseat/guards.json` | The guard registry, a tracked file in the project (`ravenseat guards`) | Advanced |
| `learning.repeats` | `true` | [Repeats on class and area](checks-and-gates.md#repeats-on-class-and-area): the finding log is counted per class and area. It prints nothing and stops nothing; the Checks tab and the proposals read it. `false` = no count, no guard failed card and no proposals from the log (doctor reports it as a weakened guard) | Advanced |
| `learning.windowDays`, `learning.areaRepeats`, `learning.projectRepeats` | `90`, `2`, `3` | The threshold: incidents (separate tasks) of a class within the window, in one area or across the project. A fix without a proven red test weighs twice | Advanced |
| `learning.guardFailedMarker` | `true` | A class back where a guard for it was in place lights the red marker on the Checks tab. `false` = the card stays at medium, without the marker | Advanced |
| `learning.proposals` | `false` | A due class and area becomes one proposed gate task, under the cap of 3 shared with the GATE lines. An H/M finding with `catchable_by` gate, probe or test does too, and `instruction` proposes a mission line (XR-3, no switch of its own). Off by default, with one setup tip and one Checks card | Advanced |
| `learning.dbProbes` | `false` | The [database probe recipes](../checks.md#database-probe-recipes) for access control and migration failures that keep coming back (pgTAP, `supabase test db`, testcontainers), shown only when a local or throwaway database is found. A gate built from one checks that its database host is local before it writes, and rolls back. Off by default: a probe gate is heavy and needs a running database | Advanced |
| `learning.recipeDamping` | `true` | [Recipe precision](../checks.md#recipe-precision): a recipe whose gate proposals are seldom accepted is listed on the Checks tab with its numbers, but no longer offered on the card. It stops nothing; `ravenseat checks recipe <id> show` offers one again. `false` = every recipe whose `when` holds is offered | Advanced |
| `learning.recipeMinProposals`, `learning.recipeMinProposalsDb`, `learning.recipeMinAccepted` | `5`, `10`, `30` | The damping threshold: a recipe below this percent accepted after this many decided proposals (accepted or declined; waiting ones do not count) is damped. A database probe recipe has its own, higher minimum, since it gets few proposals and is often declined for its cost | Advanced |
| `learning.quickGateCard` | `true` | [CI parity](../checks.md#ci-parity-for-a-built-gate): a gate guard in the registry whose command is not in `gates.quick` gets a card on the Checks tab, and one click (or `ravenseat checks quick-add <G-n>`) adds that command at the end of `gates.quick`. Nothing runs from the card, the write can only add a command (never remove or replace one) and is refused from a track worktree. `false` = no card; it weakens no guard | Advanced |
| `learning.ciParityLift` | `true` | When a gate guard's kind of check (tests, types, lint) is not run in CI, `tests-in-ci` and `quality-in-ci` are put first in their priority and name the guard. Never the red marker. `false` = the usual order; it weakens no guard | Advanced |
| `learning.idleGuardDays` | `7` | `ravenseat guards` and `ravenseat doctor` give one INFO line for a gate guard with 0 runs this many days after it was built. INFO only, it stops nothing; `0` = off, which weakens no guard. The old `learning.idleGuardInfo` is no setting any more, but `false` in the file still turns the line off; `ravenseat settings set learning.idleGuardDays <n>` turns it on with it | Advanced |
| `learning.fixtureCheck` | `true` | `ravenseat doctor` gives one INFO row (`fixtures`) for active gate guards in the registry with no red fixture: the count, up to three ids and the command. A fixture is a test file, relative to the repo root, that is red without the guard: `ravenseat guards fixture <G-n> <path>` (or `--fixture <path>` on `guards add`) writes it on the entry. Doctor only checks that the file exists and never runs it; a named file that is gone is listed too. INFO only, it stops nothing; `false` = no row, which weakens no guard | Advanced |
| `learning.packageSuggestAt` | `3` | `ravenseat doctor` gives one INFO line (`packages`) per package queue agents tried to run with `npx` at least this many times in the last 7 days although the project does not have it (the push guard's `npx-unknown` rows carry the package name, never the command): "agents asked for eslint 4 times in the last 7 days: install it as a devDependency? `npm i -D eslint`". A suggestion only, nothing is installed. `0` = off, which weakens no guard | Advanced |

<!-- settings-table:internal-learning:end -->

### File and read guards

What a track may write, read and change: protected paths, dependency files, git hooks, control files and the read
limits. `controlFiles.guard`, `controlFiles.fingerprint`, `guards.stateFiles` and `mergeGuard.mode` are always on.

<!-- settings-table:internal-files:start -->

| Key | Default | Used for | Marks |
|---|---|---|---|
| `dependencyFiles` | `stop` (Lite mode: `warn`) | A task that changes `package.json`, a lockfile (`package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, `bun.lock`, `poetry.lock`, `uv.lock`, `Cargo.lock`, `go.sum`, `Gemfile.lock`, `composer.lock` ...), `pyproject.toml`, `Cargo.toml`, `requirements*.txt`, `go.mod`, `Gemfile`, `pom.xml`, `build.gradle(.kts)` or `composer.json` without owning it: `"stop"` stops the merge like any protected path, `"warn"` warns and merges. Nothing else softens with it | Advanced |
| `guards.agentPackages` | `[]` | npm package names a guarded agent may run with `npx` although the project does not have them (not in `package.json` or `node_modules/.bin`), e.g. `["cowsay"]`. Only npm name characters (`a-z 0-9 @ / . _ -`); a bad name is ignored and `ravenseat doctor` names it. It lifts only the npx deny of `guards.agentNetwork`; an install stays denied. A non-empty list is a weakened guard | Advanced |
| `gitSurface` | `warn` | Git hooks and executing git config against the accepted baseline: `"stop"` stops receive, merge and the push check on a difference, `"warn"` only warns, except that a hook or git config written during a gate or track run still stops, `"off"` compares nothing (see "Git hooks and config") | Advanced |
| `claudeFingerprint` | `true` | The fingerprint of your own Claude setup (see "Your own Claude setup"): `start` records hashes, `receive` warns with `CLAUDE SETUP CHANGED`. `false` = off | Advanced |
| `controlFiles.guard` | `true` | The write guard for the main tree's control files (see "The main tree's control files"): a queue agent's Write, Edit or shell write to `queue.config.json`, `.claude/` (not `.claude/worktrees/`), `CLAUDE*.md`, `.git/hooks/`, `.git/config` or the plugin's own scripts is denied, and so is a `git config` or `git remote` write. Its own worktree copies stay free, and the main session is not affected. Always on; an off value is ignored | Basic |
| `guards.stateFiles` | `true` | The write guard for the queue's state files: a queue agent's Write or Edit of `queue.json`, `gate-evidence.json`, `base-health.json`, the owner log or the catalog records is denied (they change them through the commands). Always on; an off value is ignored. `queue.config.json` and the other control files are closed by `controlFiles.guard` | Advanced |
| `controlFiles.fingerprint` | `true` | `fill` and `start` record a short hash of each of those files on the task (`control_fp`); `receive` warns with `CONTROL FILES CHANGED` about a change no commit explains. Always on; an off value is ignored | Advanced |
| `ownership.sharedPatchCollides` | `true` | A path in a task's `shared_patch` that another active task has in `owned_files` counts as a shared file, both ways: the second task waits at `next` and `start` ("file x is owned by A", "file x is in the shared_patch of P"), and `merge` stops with exit 4 on such a path ("owned by B, in this task's shared_patch"; `--allow-guard` overrides and is logged). A function name in `shared_patch` matches no path, and two patches of one name stay a shared patch conflict. `false` = owned_files and shared_patch are not compared, as before; turning it off is a weakened guard | Advanced, Full mode only |
| `readGuard.enabled` | `true` | The reading guard as a whole: `false` = no denial of auto-loaded files, large files or files over `readGuard.blockLines`, and no read hint. A private path with `"read": false` (`privatePaths`) stays closed | Advanced |
| `mergeGuard.mode` | `stop` | A `merge` that changes a protected path (`protectedPaths`) the task does not own. Always on; `warn` is ignored. The stop floor (the queue config, `.claude/`, git hooks, `CLAUDE*.md`, `settings.queue.json`, the queue scripts, CI workflows, package manager configs), the instruction and config files of other agent tools (`AGENTS.md`, `.mcp.json`, `.cursor/`, `.codex/`, `.agents/`) while they are in `protectedPaths`, and a migration outside the task's block stop with exit 4 (`--allow-guard` goes past it once, logged as `guard-overridden`). Any other protected path gives a `WARNING protected path` block in the merge output and the merge goes on. A dependency file follows `dependencyFiles` | Advanced |
| `readGuard.agentTypes`, `readGuard.autoLoaded`, `readGuard.largeFiles`, `readGuard.maxLines`, `readGuard.blockLines` | `[]`, `[]`, `[]`, `300`, `2000` | The reading guard: more agent types it applies to, files Claude Code loads itself (never read again), files always read in excerpts, and the line counts that warn and that stop a read | Advanced |
| `readGuard.outline` | `true` | A denied whole-file Read of a large or long file also lists the file's outline with line numbers, at most 60 entries and a `… N more` line: Markdown `#` headings (not in code fences), JS/TS top-level `function` and `class` lines and `export` lines, SQL `create` statements. It stops nothing and fails open: another file type, a binary file, an unreadable file, a file over 1 MiB, a scan over 200 ms or nothing found gives the denial text as before. `false` = the denial text without it | Advanced |
| `mission.outline` | `true` | The mission gets a "Where things are in your files" section after the read-first list: the same outline (headings and top-level declarations with line numbers) of the task's owned files over 150 lines, at most 50 lines in all. It stops nothing and fails open: any error gives the mission without it. `false` = no such section | Advanced |
| `readGuard.trim`, `readGuard.trimLines`, `readGuard.trimPatterns` | `true`, `400`, `[]` | The trim: a whole-file Read of a noise file (a lockfile, a log or `.jsonl` file, the queue's own data, a saved tool output, or a file matching one of the `trimPatterns`) or of a text file over `readGuard.blockLines` returns its first `trimLines` lines (the last ones for a log) with a note, instead of a denial. A Read with offset or limit, an image, a PDF or a notebook is never trimmed. `false` = such a read is denied as before | Advanced |
| `reads.mode` | `wait` | Read ownership (the task field `reads`): `wait` = a task waits while one reads a file the other changes; `warn` = it starts with the overlap named (`READS WARNING`, `explain`, the mission). `doctor` names any other mode | Advanced, Full mode only |
| `locks` | `{ "mode": "soft", "hard": null, "protectedHard": false }` | File locks between tasks that own the same file. `mode` `soft` (the default): both tasks start, the overlap on an ordinary file is a `SOFT LOCK` note in `start`, `fill` and `next`, and they merge one at a time (the second may need a hand merge); an overlap on a hard path (a migration, a hotspot, `CLAUDE*.md`, `README.md` or an entry of `hard`) still blocks. `protectedHard`: `true` makes a protected path hard too. `mode` `hard`: every file overlap blocks, as before. `hard`: `null` = the built-in list (package and lock files, snapshots, generated and minified files); a list of patterns replaces it | Advanced |
| `hotspots` | `[]` | Shared config many tasks need to touch (a route table, a registry, a central index), in the same pattern forms as `protectedPaths`. A hotspot can never be in a task's `owned_files`; a task that may change one names it in `hotspot_patch`, and only one active task can hold it at a time. A track that changes a hotspot it has not agreed gets a write warning, the pulse and `receive` say it, and `merge` stops with exit 4 (`--allow-guard` overrides and is logged). The track writes a wiring spec instead (`WIRE` lines), and the owner or the hotspot holder applies it; `done` waits until each item is closed (`wiring.stop`) | Advanced, Full mode only |
| `contextGuard.blockOtherChats` | `false` | Chats that are not the orchestrator are stopped at 400k context instead of only getting the warning | Advanced |
| `guards.promptShape` | `true` | A shell command whose shape makes Claude Code open a permission dialog (command substitution, a heredoc, a script that writes files, a redirect into a file, a file copy or move (the main session may run one `cp -n` with full paths to a place outside the project), a hand worktree removal, a hand process kill (for an agent only taskkill and Stop-Process)) is denied at once with the way around, so unattended work does not wait for your click; every such deny names this key. `false` = these commands go to Claude Code's dialog as before. `QUEUE_PROMPT_SHAPE=off` turns the whole hook off | Advanced |

<!-- settings-table:internal-files:end -->

### Command and secret guards

What an agent may run or send out: push, network, deploy, the main session's overrides, the secret scans and the
opt-in checks. The main switch is `agentGuard.enabled`.

<!-- settings-table:internal-guards:start -->

| Key | Default | Used for | Marks |
|---|---|---|---|
| `secretScan.maxBytes`, `secretScan.timeoutMs` | `2000000`, `3000` | The limits of the secret check before a push (`secretScan.enabled`): a larger diff is scanned whole by gitleaks when it is on PATH. Without gitleaks, or when a git or gitleaks call goes over the time limit, it is not scanned and the push asks instead, saying why; it is never let through unchecked | Advanced |
| `injection.ownerMark` | `true` | The owner mark: each mission (task and round) gets a mark of its own (an HMAC with a local key in the data folder, `owner-mark.key`, never pushed) in its frame and on the owner answer and bonus headings. `receive` prints `SUSPICIOUS CONTENT` and the review package gets a "Suspicious content" section when the report claims owner approval without that mark, or carries another mark. A warning, never a stop; cloud missions are not checked. `false` = no mark and no check | Advanced |
| `secretScan.allowlist` | `false` | Off by default. On: `doctor` (row `allowlist`) reads the commands Claude Code has approved (`permissions.allow`, `ask`, `deny` in `.claude/settings.json` and `.claude/settings.local.json`, also in the agents' worktrees) and names one with a key as `<file>: permissions.allow[3]`, never the key: FAIL in a tracked file, WARN on disk. The same setting covers `.mcp.json` (row `mcp`): a key in a server's `env`, `headers`, `args` or `url` is named as `<file>: mcpServers.<name>.env.<KEY>`, FAIL when tracked, WARN on disk, with `${ENV_VAR}` as the fix. Off: one INFO line in `doctor`, only while a key sits in a tracked file (never which), also when the Checks card is set aside; `doctor --all` shows it always | Advanced |
| `permissionsCheck.enabled` | `false` | Off by default. On: `doctor` (row `permissions`) names the broad rules in the tracked `.claude/settings.json`: any shell command (`Bash(*)`, a bare `Bash`), network tools, `rm`, `git push`, `WebFetch` without a domain, and `defaultMode` `bypassPermissions` or `acceptEdits`. WARN for any shell command and the two modes, INFO for the rest; a narrow rule such as `Bash(npm test:*)` is fine. Only `bypassPermissions` in the tracked file raises the Checks card to important | Advanced |
| `dbGuard.localOnly` | `false` | Off by default. On: a database probe gate (`pg_prove`, pgTAP, `supabase test db`, `sqlx test`, also through an npm script) whose database is not local (`localhost`, `127.0.0.1`, `::1`, a socket or a Docker service name) is refused before it runs: red, one `REFUSED (dbGuard.localOnly)` line with the host, never the URL. It reads a URL or `-h`/`--host` in the command, a `PGHOST=` prefix and `supabase ... --linked`, else `DATABASE_URL`, `TEST_DATABASE_URL` and `PGHOST`. Applies to the gates and the base gate, and a refused run is never rerun as flaky. Known limits: a short single-word host is taken for a Docker service name, so counts as local, and a URL inside a file (a config or an .env the probe reads) is not read | Advanced |
| `gitignoreCheck.enabled` | `false` | Off by default. On: `doctor` (row `gitignore`) checks with your global gitignore switched off that the project's own `.gitignore` ignores what Ravenseat keeps local (the lines `setup` writes, the configured `dataFolder` and `timeLog`, `.claude/worktrees/`), and FAILs a tracked file in it. Off: one INFO line in `doctor`, only while an important gap is there, also when the Checks card is set aside; `doctor --all` shows it always | Advanced |
| `secretScan.historyDepth` | `200` | How many of the newest commits `ravenseat secrets scan --history` reads (their added lines) for keys, also ones deleted again later; `--history <N>` overrides it once and `--all-history` reads every commit. About 2 s for 200 commits on Ravenseat's own repo. The scan runs only on your command; doctor never reads the history | Advanced |
| `secretScan.rescanDays` | `14` | `doctor` (row `keyscan`, INFO) and the Checks card `secret-scan-due` suggest `ravenseat secrets scan --history` when no scan has run, or the last one is older than this many days. `0` = no reminder. Open findings from the last scan show as WARN whatever this says. Doctor reads only the saved result and never scans | Advanced |
| `guardLog.enabled` | `true` | Every deny and ask from the push, write and read guard is one row in the time log (`guard-deny`, `guard-ask`: guard, rule, agent type, task, time, never the command); `doctor` (row `guards`) and the board's Statistics tab count them per track. `false` = no such rows, a weakened guard | Advanced |
| `guards.secretReads` | `log` | A guarded agent that prints secrets in a shell command: `cat`, `type`, `Get-Content`, `head`, `tail` or `less` of a `.env*` file (not `.env.example` and the like) or a `.pem`/`.key` file, `printenv`, `env` or `set` with no arguments, `Get-ChildItem env:`. `log` = allowed, one `guard-log` row in the time log (guard `secrets`, the rule, never the command), counted per track on the Checks tab. `block` = denied, with the hint to reference the variable instead (`psql "$DATABASE_URL"`). `off` = nothing. Block can stop work, so it is not the default | Advanced |
| `guards.onHookFailure` | `allow` | What Claude Code does when the push guard or the write guard process itself fails (cannot start, crashes, times out, invalid output). `allow` = it runs (`"continue"`); `block` = the call is refused (`"onFailure": "block"` on those two hooks). Setup writes it into a vendored install; the plugin's `hooks/hooks.json` always blocks, and doctor says so. In both installs it also decides what the write guard does on an error of its own or when its 25 s run out: `allow` = the write runs, `block` = it is denied. The read guard always blocks when it fails, whatever this says. Allow by default (owner 17.12): a forced push, a branch delete and `--mirror` are still denied, by the push guard's own fallback on an internal error and by the permission deny rules setup writes when the hook does not run, so block only stopped harmless calls | Advanced |
| `guards.unreadCommand` | `agents` | A shell line whose program is only known at run time (a variable or `$( )` as the command word, such as `$x$y` built from pieces) and that has no push word left (the push guard, rule `unread-command`): `agents` = denied for queue agents, who must write the program by name (`"$NODE" x.js`, PowerShell `& $exe`); `all` = also a question in the main session; `off` = such a line runs, and is still stopped when it has the word push in it. The old `true`/`false` read as `all`/`off`. Default `agents` by the owner's decision of 02.12.2026 | Advanced |
| `redact.envValues` | `true` | The exact values in the main tree's `.env`, `.env.local` and `.env.*` files (never `.env.example`, `.sample`, `.template`) are removed as `[REDACTED:env-value]` from everything Ravenseat stores from transcripts and commands: gate and done tails, the review package, the SILENT snapshot, the time log's remark. Held in memory only, never written or logged; values under 6 characters and plain ones (`true`, `localhost`, numbers, a URL without a password) are skipped. It stops nothing. `false` = the pattern redaction alone, a weakened setting | Advanced |
| `agentGuard.enabled` | `false` | `false` (default): the push, network and write guards apply to the queue's own agent types only (track, track-d, the reviewers, triage, ask, researcher), which are always guarded; your own subagents (Explore, general-purpose, a custom one) work under the main session's rules, except that a subagent never pushes (the base, another branch outside `push.allowBranches`, tags) or force-pushes. `true`: they apply to every subagent, whatever its agent type; read-only commands stay allowed. The main session is never guarded | Basic |
| `guards.agentNetwork` | `deny` | The network guard for guarded agents: curl, wget, `Invoke-WebRequest`/`iwr`, `gh` beyond its read-only list, a pipe into a shell, an address after a variable command, and npx with a package that is not in package.json, `node_modules/.bin` or `guards.agentPackages` (a question until tc1; the deny now points to the mission's "Tools here" line), and npx/npm exec with another registry or npm config (`--registry`, `--userconfig`, `--globalconfig`, an `npm_config_*` variable; an `.npmrc` is not read). `deny` = all of them denied; `ask` = every one of them asks; `off` = none of them (a weakened guard). Writing through the node_modules link stays denied | Advanced |
| `agentGuard.queueRules` | `true` | The push guard's queue agent rules: never push (any form), no git aliases, exec keys or non-builtin subcommands, only the allowed queue commands, no migration run, no unread or push-shaped line, no touch of the gate evidence. `false` = queue agents get the main session's push rules instead (a weakened guard). The network guard (`guards.agentNetwork`), the control file write guard and the denial of queue commands that write `queue.config.json`, override flags and `--by owner` stay | Advanced |
| `agentGuard.except` | `[]` | With `agentGuard.enabled` true: agent types (from your own `.claude/agents`) the guards leave alone, e.g. `["my-deployer"]`. The queue's own agent types can never be listed out. `ravenseat doctor` gives an INFO line per entry, and an entry is a weakened guard | Advanced |
| `agentPushBlock.enabled` | `true` | A git `pre-push` hook that stops a push from a track's worktree, also when the push guard never saw the command (a script the agent ran). `fill`, `start` and `resume` install it in the hooks folder git uses (after the first line of an existing shell `pre-push` from husky, lefthook or your own, which keeps running), and `prepare-track` marks the worktree. Pushes from the main checkout and from worktrees you made yourself are not affected while Claude Code is the orchestrator; while another client is, they go only from your own terminal, or with Codex on your "push" or your yes in the Codex chat, or as `push.mode` allows. When the Codex chat cannot be read and `push.mode` is `owner`, an ordinary push also goes through, with one line that says so, unless the base is red. Each command that records the orchestrator turns this on and off: `ravenseat orchestrator pulse`, `fill`, `start` and the others that continue the session. With several queues in one repo it stays on until none of them records another client. The git surface baseline knows the block, so it never stops `receive`. Always on; an off value is ignored | Advanced |
| `secretScan.testPrefix` | `fake-` | Fake secrets in tests: at receive, a hit whose matched value starts with this prefix in a test path (a `__tests__/`, `tests/`, `test/` or `fixtures/` folder, or a `*.test.*` / `*.spec.*` file) does not stop the merge, for the built-in scan and gitleaks alike. A real provider key behind the prefix (a cloud access key, a GitHub or chat bot token), a JWT whose payload does not hold the prefix too (a fake one carries it, for example a `sub` of `fake-user`) and a real key on the same line still stop. Each one gets `SECRET (test fake, allowed): <file>:<line> (<rule>)`, never the value, a count line, and a `secret-test-fake` row in the time log. On by default (the owner's choice: an ordinary test of token handling no longer waits for `--allow-secret`). `""` = off, every hit stops; so does an unsafe prefix (not a letter, two or more letters or digits and `-` or `_`, such as `"e"` or `"fake"`, or the start of a provider token such as `ghp_` or `xoxb-`), which doctor names as weakened. A real signed JWT whose claims happen to hold the prefix still passes, so a fake JWT is a test value not signed with any real key, and a real one never goes in a test file. Limits: with gitleaks, a provider key gitleaks knows but the built-in list does not (such as `shpat_`) behind the prefix passes; and a quiet test path (a `__tests__/` folder, a `*.test.*` file) gets no built-in generic, URI or `.env` hit at all, so only the provider patterns and JWTs are checked there. The push check is not changed | Advanced |
| `guards.askRepeatHint` | `3` | When the push or write guard asks the same kind of question (the guard, the rule and the command shape, such as `git push`) for the Nth time in one session, the question gets one extra line: what repeated, how many times, and the smallest fix: the guard's own setting (`ravenseat settings`) when the step is expected, or "queue a fix" when the question looks like a false alarm in Ravenseat itself (only that for a line the push guard cannot read). It never offers a `permissions.allow` rule: Claude Code shows a hook's question even when an allow rule matches. Once per pattern per session; the guard still asks and nothing is allowed. Counted in `guard-asks.json` in the data folder, with the command shape only. `0` = off. On by default: it only adds a line to an ask that already happens | Advanced |

<!-- settings-table:internal-guards:end -->

### Permission prompts

The allow and ask rules Ravenseat is to keep in your `.claude/settings.local.json`, so queue work does not prompt for
every step: a master switch and six groups, each with its own off switch here, in `ravenseat settings` and on the board.
Saved only for you (`queue.json`, like `settings.local.json`). A switch changes the rules only after you have run
`ravenseat setup --settings` once; no hook writes settings by itself. Every group needs `permissions.enabled`. These are
the rows only so far: nothing reads them yet, and no rule is written (the rule generator and the managed write follow).

<!-- settings-table:internal-permissions:start -->

| Key | Default | Used for | Marks |
|---|---|---|---|
| `permissions.enabled` | `true` | Ravenseat keeps a small set of allow and ask rules in your .claude/settings.local.json so queue work runs without a prompt for every step. Off: Ravenseat removes every rule it wrote and adds none; your own rules stay | queue.json |
| `permissions.queueRead` | `true` | Queue commands that read (show, info, state, since, stats, cost, doctor, checks, decide list) run without a prompt. Some can also write, for example plan (`plan new`, `plan edit`), `since --mark`, `pulse-check --hold`, `catalog propose` and push-check, which clears a recorded CI red that is green again and accepts a known git default | Advanced, queue.json |
| `permissions.queueWork` | `true` | Queue commands that change only the local queue (add, edit, fill, start, receive, merge, triage, gates, test, question, resolve, handover and similar) run without a prompt. Overrides such as `--force`, `--allow-*` and `--by owner` still ask you | Advanced, queue.json |
| `permissions.gitLocal` | `true` | Local git steps run without a prompt: git add, git commit, git worktree add and prune, git fetch, git branch for a new branch. Push, reset --hard, clean, branch -D and worktree remove still ask | Advanced, queue.json |
| `permissions.folders` | `true` | Queue worktrees and the data folder that lie outside the project become working folders (file access only, no settings are loaded from them), so reading and editing a track's files does not ask | Advanced, queue.json |
| `permissions.checkpoints` | `true` | Ask rules for the steps that must have your yes: force push, publishing to GitHub, deleting branches and worktrees, reset --hard, clean, installing packages, stopping other programs. They hold even if the plugin is turned off. `false` = no such ask rules, only the guards still ask: a weakened guard | Advanced, queue.json |
| `permissions.tests` | `false` | The project's own test commands from queue.config.json (`gates.quick` and `gates.full`, as written) run without a prompt when called directly. Prefer `ravenseat test` and `ravenseat gates`, which are covered by queue work. Off by default: test commands run the project's code and can be `npx` | Advanced, queue.json |

<!-- settings-table:internal-permissions:end -->

### Merge and push

<!-- settings-table:internal-push:start -->

| Key | Default | Used for | Marks |
|---|---|---|---|
| `merge.strategy` | `merge` | `"merge"`: one merge commit per task. `"squash"`: one commit per task with one parent (a linear history), with Queue-Task and Queue-Tip trailers | Advanced |
| `git.commitStyle` | `plain` | Merge commit subjects. `"plain"`: the queue subject. `"conventional"`: `<type>(<area>): <title> (<id>)`, accepted by commitlint config-conventional | Advanced |
| `push.ciWatchIntervalSec`, `push.ciWatchTimeoutMin` | `60`, `90` | How often the CI watch (`push.ciWatch` `github`) asks GitHub how the runs are going, and after how many minutes it stops with a timeout (exit 10, no fix task) | Advanced |
| `push.ciFixType` | `null` | The one of [your own task types](#your-own-task-types) that the fix task of the CI watch gets, with the class the type builds on, never below `K`. Empty = no type, class `K` | Advanced |
| `push.minTasks` | `10` | Batch push threshold, counted in merged tasks since the last push. With `push.mode` `threshold` the push guard asks before a plain push of the base branch below `minTasks` (0 = off); with `owner` your word decides and the count is only shown, and `per-merge` has no batch. From 50 merged tasks a batch is LARGE (fixed). `threshold` with 10 for projects with expensive CI (see orchestration.md, Batch push) | Advanced |
| `push.proofNoteCommits` | `100` | `ravenseat push-check` and the pulse print one `PROOF NOTE` line when more than this many unpushed commits on the base branch have had no green full run and no recorded CI proof. The line names the ways to a proof that are set up: `ravenseat gates --full`, and with `push.ciProof` on and a workflow in `push.ciProofWorkflows` also a CI proof. It never blocks, asks or changes an exit code. `0` = off | Advanced |
| `push.allowBranches` | `[]` | Branches the main session may push besides the base, for pull request flows: `["feat/*"]`, where `*` is any text. Edit the list by hand in `queue.config.json`; the one entry a command adds is the batch branch of `ravenseat pr`: `ravenseat settings set push.allowBranches 'ravenseat/batch-*'`, which keeps the others. A forced push of such a branch asks first. Queue agents never push, a forced push of the base or a delete stays denied, and the secret scan runs on these too. Without it, you can also point `baseBranch` at an integration branch and open the pull request from that | Advanced |
| `push.controlsWarning` | `true` | The push guard asks before a plain push of the base branch when the project has no gates, with how many commits go out. It never blocks, and with `push.mode` `owner` your "push" answers it. No CI config is not asked about: push-check says it. `false` turns the question and push-check's line off; `ravenseat controls dismiss` stops it for this project only (push-check still names what goes missing later) | Advanced |
| `push.chatWord` | `true` | With `push.mode` `owner`, your own "push" in the chat is the approval: the owner-mode question is skipped when your newest chat line with the word `push` (any case; loop and pulse prompts and pure system messages are not your lines) is under 24 h old and not spent. A newer line of yours after it (`how is it going`) keeps the word only when the orchestrator names each such line on the push itself, `git push origin main # reading: how is it going`, as read and no stop; a line it leaves out makes the push ask. A message of yours it has not read yet holds the push until it has, with no question to you; only when a later message of yours has come in and the unread one is over 10 minutes old does it count as lost and stop holding. Whether the line means push now (`push on green`, `ingen push`, `push in 2 days`) is the orchestrator model's call before it pushes, not the guard's. It also covers the CI fix re-pushes while CI on a tip it pushed is red or pending, and is spent once CI is green there (with the CI watch off: until the 24 h limit). That re-push cover outlasts your newer lines, so the model decides on them too: a stop line from you after a push holds the CI-fix re-pushes. The guard then says `I pushed on your chat word "push" (<time>) by default (push.chatWord on).`, one sentence that tells the model the code only checks for the word and the model judges what you meant, and `To change it: ravenseat settings set push.chatWord off (every push asks again).` Anything it cannot read asks, and so does a use it cannot record after one retry. A forced push, a red check and the secret scan keep their checks, and another branch goes only when your line names it (`push docs-fix`): once, and that line does not push the base too unless it names it (`push main and docs-fix`). An ordinary word such as `release` or `new` does not hold back the base: `push the new release` lets the base go. When a branch is called `release`, that line names it too, so it lets that branch go as well, once; when the branch goes first, the base needs a new "push". A branch in `push.allowBranches` needs no naming: in Codex and Antigravity it goes on any such line under 24 h old, as often as needed, also when that line names or was used for another branch, and its push never opens the base (in Antigravity, when you write a newer line before the word is used, the push needs a new "push" from you, also when it names that line as read); in Claude Code it needs no line at all. A plain yes (`yes`, `ja`) right after one question that names the push (`Did you mean push of main at <commit>?`, or another branch, `batch/`, or a tag) counts too: for that target at the tip of the question, once, within 30 minutes, and only for a plain `git push <remote> <target>` alone on its line. The question must be alone in its message, or end it on a line of its own after a full sentence; with a list marker, a colon or any text after it, the yes does not count. When the question names no commit, a target that moved after it is held, and the orchestrator asks again with the commit named. `false`: every push asks again, and no yes counts | Advanced |
| `approvals.mode` | `ask` | `ask`: every guard question in the main session is Claude Code's dialog. `queue`: no dialog; the guard denies the line and queues it as owner question `ask-<n>` with the exact command, and the orchestrator works on. `night`: queue inside `limits.nightWindow`, ask outside. `ravenseat away on\|off` switches queue by hand. Answer in `/ravenseat:decide` or on the board, then `ravenseat away apply --by owner` checks each approved line again and runs it once | Advanced |
| `approvals.ownerLine` | `log` | What happens to a `--by owner` call whose `--owner-said` is not your newest chat line, does not name the ids it acts on, was already used for the same call, or is over 30 minutes old. `log`: it runs and one note line records it, so no permission dialog stops unattended work. `strict`: the same, except that a line over 30 minutes old is refused with text. `ask`: Claude Code's dialog opens as before (also for `add --by owner` with no owner line) | Advanced |
| `approvals.assent` | `loose` | How a short owner yes counts. `loose`: "yes", "as recommended", "yes to both" or "as recommended on 2 questions" approves the ids named in the question part of the main session's last message (the paragraph with the last `?`), one call per command and id set; a count must match the asked ids; a line that holds an id back ("yes but wait with X-1") passes no call on it; the line stays usable 30 minutes while your newer messages neither name those ids nor say no or wait. `rigid`: the yes covers a call only when that whole message named exactly the call's ids, and a newer message makes it stale. In both modes protected-file grants, bulk decides, pushes and critical steps keep their dialog, except that a short yes to one question that names a push lets that one push through (`push.chatWord`) | Advanced |
| `approvals.dialog` | `off` | `off`: no guard opens Claude Code's permission dialog. A step that would ask is refused with one line: `Held (<rule>): <what was held> Ask the owner in chat: <question>? ... If they answer "override", run this same call again: it goes through once.` The orchestrator asks you in the chat and waits; it never retries the step in a way that raises a dialog. The word is `approvals.overrideWord`; where it cannot open the step, the line says how the answer is recorded instead. `on`: those steps open the dialog as before. Hard denials (force push, branch delete, mirror, secrets) stay denials either way | Advanced |
| `approvals.protectedGrantDialog` | `off` | `on`: a `--by owner` grant of a protected file (`edit --add-files`, `--files` or `--json`, `add --file`, a `resolve --choice` of a file-grant question) asks in Claude Code's dialog even when `--owner-said` quotes your latest chat line, and the dialog has one line naming this setting and how to turn it off. `off`: such a grant passes on your chat line like any other owner call; `add --file` (its task file is read at run time), a folder, a glob, a path that is not plain, a file list known only at run time, a bulk `decide`, an `ask-<n>` line and the critical steps still ask. Turning it off is a weakened guard and asks for `--i-understand` | Advanced |
| `push.irreversible` | `deny` | The main session's forced push, `git push --all`/`--mirror`, `--tags` (when `push.tagAsk` is `false`) and a delete of the base branch on the remote: `deny` (push from your own terminal), `ask` (one question), `off` (judged as a plain push, so the tracking check and the base push questions still run). Agents are always denied. `ask` and `off` are a weakened guard | Advanced |
| `push.unreadAsk` | `ask` | A push in the main session the push guard cannot read: no branch it can determine, `send-pack`, `subtree push`, a git subcommand or program known only at run time, an encoded PowerShell line. `ask` = one question; `off` = it runs (a weakened guard). Queue agents are denied either way. `guards.unreadCommand` covers only such lines with no push word | Advanced |
| `push.tagAsk` | `true` | `true` (default): the main session's `git push <remote> <tag>` (also `refs/tags/<tag>`, `tag <tag>` and `refs/tags/<tag>:refs/tags/<tag>`, not `<tag>:<tag>`) asks first, saying it is a tag, when the tag's commit is already on `<remote>/<baseBranch>`, and a plain `git push --tags`/`--follow-tags` asks first. With `push.chatWord` on, one of these lets that one tag push through once without asking: your own "push" as the newest chat line, your plain yes to the one question that names the tag push, or your clear order of it (`push tag v1.2.0`; `update the tag on github` when that is the one tag in question). The line may start with `cd <the project's main folder> &&`. A bare "push" needs no question before it, counts for 24 hours and also for a tag made after it; it is held when it answers a question about another tag or commit, or about a push of the base branch only (there "push the tag" sends the tag), and once it has sent a tag, a later push of the base branch needs a new "push". For a yes or an order, a tag made or moved after it was asked for is held unless its commit was named, so make the tag first. A denial in `dontAsk` and `bypassPermissions`. Agents, a forced or deleted tag and another source stay denied; a tag on a commit the remote base lacks is judged as a branch push (`push.otherBranches`). `false` = both denied | Advanced |
| `push.otherBranches` | `ask` | `ask` (default): the main session's plain `git push` of a branch other than the base and outside `push.allowBranches` asks first (a denial in `dontAsk` and `bypassPermissions`), except with `push.mode` `owner` when your "push" names that branch or you said yes to the question that names it; the secret scan and the tracking check run on it as on an allowed branch. `deny`: denied, as before 12.12. Agents never push, and a forced push or a delete keeps its own deny | Advanced |
| `reviewItems.stop` | `true` (Lite mode: `false`) | Each `FINDING` line of a chosen reviewer becomes an item on the task (`merge`, `resume --reason fix`), and `merge` (before any git step, the list also in `merge-<id>.log`), `set <id> done` and the done step of `merge` refuse while one is open, with the commands that close it (`ravenseat review-item`). `false` = done passes and says `REVIEW ITEM STOP OFF`; the items stay open. Off in Lite mode, the same as `reviewItems.stop`: a first try should not meet a hard stop. Turning it off is a weakened guard | Advanced |
| `fold.auto` | `false` | Fold related work into tasks (lib/logic/foldWire.js). At add, a new waiting task whose files fall inside a waiting task's owned files (or overlap it with the same test pick) is folded in as a part; a weaker fit (overlap, or the same reviewers, project and feature) prints a `FOLD SUGGESTION` and changes nothing; `add --no-fold` keeps a task of its own. At fill, such waiting items are swept into a task just before it starts. A running task never takes a fold: a small new task on its files gets `depends_on` it instead. At a fix round the open deferred LOW findings ride the round, and `review-item --defer-all-L` makes the review-rest task only at the clean merge. `false` = no fold, as before | Advanced |
| `review.requireFindings` | `true` | `merge` stops when a reviewer chosen for the class has no `FINDINGS` report after the review package, or the newest one has `H>0`. `merge --allow-unreviewed` goes past it (owner only, logged as `unreviewed-overridden`). `false` = no gate; the findings are still recorded. Turning it off is a weakened guard | Advanced |
| `merge.partialStop` | `false` | `merge` stops when the last `receive` was a PARTIAL delivery; `merge --allow-partial` goes past it once (logged as `partial-overridden`). `false` = the merge goes on with one WARNING line (logged the same way) and the task stays in review until a finished delivery, unless `merge.partialSplit` (the default) closes the merged part and splits the rest into `<id>-REST`. With `merge.autoAgreed` on (the default) an agreed task merges as `partial-auto` instead, so the stop holds only tasks that are not agreed. Turning it off is a weakened guard | Advanced |
| `merge.autoAgreed` | `true` | Agreed work goes on without an owner yes; only push needs the owner (owner 11.12, `lib/autoAgreed.js`). `true`: a PARTIAL delivery of an agreed task (any task past the proposal) merges its finished part without `--allow-partial`, logged as `partial-auto` (not an override), and the task stays in review for the rest, unless `merge.partialSplit` (the default) closes the merged part and splits the rest into `<id>-REST`; `merge.partialStop` then holds only tasks that are not agreed. A track's `edit <id> --add-files` also grants nearly every protected source, test and doc file (logged as `files-auto-granted`), and receive's owner command leaves those out. A guard (the push guard, `lib/approval/` and the grant rules too), a hook, a `.json` data file in the plugin's code folder, a pure test, lint or type config (`vitest.config.*`, `eslint.config.*`, `tsconfig*.json`), an auth or RLS file the mission names, or another sensitive file granted this way is a `review-grant`: receive lists it and starts reviewer-security with the file named. Folders, secret and env files, `settings*.json`, `hooks.json`, the queue config, CI, migrations, `.claude/` and other tool setup, `CLAUDE.md`, package files and lockfiles, configs that hold more than checks (`pyproject.toml`, `Cargo.toml`, `setup.cfg`, `tox.ini`, `Makefile`, `Justfile`, `.pre-commit-config.yaml`), a `*.baseline.json` whose guard the task does not own, an auth or RLS file the mission does not name, and a guard, hook, config or named file the mission says not to change (by its path, its bare name or a folder above it) stay the owner's. Known limit: a ban written as a list under a header, or as an "outside" or "except" sentence, is not read, so name the file or folder in the same sentence as the ban. A track's file question registers only the files `--add-files` would refuse or these rules ask for. A review-rest task with only LOW findings from agreed work starts approved when these rules give it every repo file the findings name (a guard or hook among them is a `review-grant` too); else it is proposed, and the line says which file. A track's `question` in the category `technical` is refused unless it carries an owner action (`--action`, the file grant the owner applies): the track decides it and records it under Assumptions. Night runs (`run --once --auto-merge`) still skip a PARTIAL delivery. `false` = the stop until `--allow-partial`, owner grants and every question, as before. Doctor names the value in one INFO row; neither value is a weakened guard | Advanced |
| `merge.partialSplit` | `true` | A green partial merge closes the task and splits the rest (owner 15.12, `lib/partialSplit.js`). `true`: after a merge of a PARTIAL delivery (`partial-auto` or `--allow-partial`) the task is set done the same way the done step does (open review items and WIRE items still hold it), and `<id>-REST` (then `-REST2`, ...) is added in waiting: title `<title> (rest)`, a mission with only the open points of the newest report (none open: no rest task), the owned files minus the merged ones when the report names the rest, the same project, feature, class, focus stage and priority, and `split_from: <id>`. Tasks that depend on `<id>` are released; one whose id the rest names waits on `<id>-REST`. The merge says `SPLIT <id>: merged part done; rest is <id>-REST (waiting)`. `false` = the task stays in review with `delivered_partial` until a finished delivery, as before. Not a weakened guard | Advanced |
| `merge.autoBatch` | `0` | With more than this many tasks ready to merge (received, the quick gate green on the tip, no open block), `pulse-check` starts one run by itself (`merge --auto-batch-run`, detached, log in `<dataFolder>/runs/`; it merges only the set the pulse started, while on, with each task still ready): `merge --batch --plan`, the batch on a BATCH verdict, then the cost-solo merges in delivery order, each with all its checks. Under `<dataFolder>/auto-batch.lock` (two never run) and once per set of tasks on one base head. While a stale lock is moved aside, another run can create a new lock in the short window before the link back; the run that lost it stops at its next step's lock check, so at most the step under way overlaps. `0` = off (the default until the batch path guards RV-BM1 and RV-BM2 are on main; then set `3`): the pulse only names `MERGE BATCH` | Advanced |
| `merge.maxTracks` | `0` | Small batches (BM-SMALL, lib/batchSlots.js): the ready tasks, oldest delivery first, fill batches of this many; the pulse's auto batch run merges the first full one (plan, the quick gate it needs or none, fast-forward) and the next batch starts from the new base head. A class K task green on a branch that contains the base head counts alone. `pulse-check` prints `BATCHES`, receive `BATCH SLOT` (the batch and the slots left). `0` = off: `merge.autoBatch` as before. Wins over `merge.autoBatch`; cut to `mergeBatch.maxSize` | Advanced |
| `autonomy.transitions` | `off` | The deterministic steps `pulse-check` takes by itself (`lib/autonomy.js`). `off` (the default in the trial period): it only names the next command. `safe` or `full`: a delivery whose `track-result.md` RESULT line says `status=DONE` or `PARTIAL`, `gates=TARGETED` or `OK`, how many owner questions it has and a `head=<sha>` equal to `refs/heads/<branch>` is received by `pulse-check` itself, as a wait-mode run of the same `ravenseat receive` (one at a time, once per task, head and kind, kept in `<dataFolder>/auto-transitions.json`; the next wake-up prints a `NOOP AUTO RECEIVE` line). RED, a head mismatch, an old line without `head=` or anything it cannot read keep the `RECEIVE` line as before; a start that fails is not tried again on that head. In Claude Code the receive starts when the track's agent ends, and the session gets one line with the agent's report: the receive runs, or it did not start, why and the command to run. Nothing merges by itself while a delivery is PARTIAL or an owner question of the task has no answer. `safe` or `full` also lets the pulse and `fill` pack the batch queue: a group at its lower target, or one whose oldest task has waited over 24 hours (one `AUTO PACK` line each, undone with `ravenseat undo`) | Advanced |
| `wiring.stop` | `warn` (Lite mode: `false`) | Each `WIRE <file> \| <what>` line in a track's report becomes an open item on the task (`receive`). `warn` = done passes with a WARNING line while one is open. `true` = `set <id> done` and the done step of `merge` refuse while one is open, with one line per item and the commands that close it (`ravenseat wiring <id> <item> --commit <sha>` or `--reject "<reason>"`). `false` = done passes with open items and says `WIRING STOP OFF`; the items stay open. Turning it off is a weakened guard | Advanced |
| `push.ciRedBlocksMerge` | `false` | A failed CI check (the CI watch) stops the next push of the base branch until its fix task `CI-<sha7>` is merged or a newer run of the same workflow is green (push-check rechecks once per run, the pulse with `push-check --ci-recheck`); `ravenseat merge` goes on. `true`: the base is marked red as well, so merge lets only the CI fix task through until CI is green again | Advanced |
| `migrations.filePattern`, `migrations.blockSize` | `^(\d+)_.*\.sql$`, `10` | The pattern whose first group is the migration number, and how many numbers a task reserves | Advanced |
| `migrations.pushCommand`, `migrations.environmentFile`, `migrations.allowedEnvironment` | `null`, `null`, `[]` | `merge` runs the push command after merging (skip with `--without-migr-push`), but only when the environment file names an allowed environment | Advanced |
| `migrations.pushTimeoutSec` | `300` | The time limit for the migration push in `merge`: a push still running after this many seconds is stopped with a STEP TIMEOUT line, the merge state is kept and `ravenseat merge <id> --resume` continues once the cause is fixed | Advanced |
| `merge.hooks` | `{ "preGate": null, "postGate": null, "postPush": null, "timeoutSec": 60 }` | Optional argv-only commands (`string[]`, no shell strings) run at named merge steps: `preGate` (before the merge commit, on the track tip: a hold or fail leaves the base untouched, and after the answer `ravenseat merge <id>` runs again), `postGate` (after gates, before done, on the merge commit: a hold blocks `push-check` until answered, then `ravenseat merge <id> --resume`) and `postPush` (asynchronously after a detected push). On Windows the program must be an executable (`node`, `git`, a `.exe`): `npm` and `.cmd`/`.bat` files do not start without a shell, so call `node <path to npm-cli.js>` or the tool's own script. Receives allowlisted `RAVENSEAT_TASK_ID`, `RAVENSEAT_BASE`, `RAVENSEAT_SHA`, `RAVENSEAT_MERGE_RANGE`, `RAVENSEAT_MERGE_STEP` and JSON on stdin; exit `0` passes, `2` holds the merge with a visible owner question (`<id>.merge-hold-pre` or `-post`; once answered the step passes), any other exit or timeout fails. No automatic merge takes a task a launcher started: launched tracks run without Claude Code's agent guards (unless `tracks.autoMerge` is on). `receive`, gates and `merge` remain the safety boundary | Advanced |
| `commits.trailers` | `[]` | Lines in `Token: value` form (for example `Signed-off-by: Name <mail>`) added once each to ravenseat's merge commit messages; a line in another form is left out and `ravenseat doctor` names it | Advanced |
| `commits.signTimeoutSec` | `60` | With `commit.gpgsign` on, a ravenseat commit is stopped after this many seconds with one `COMMIT SIGNING` line, so a signing prompt in a hidden shell cannot hang a merge (5 to 600; another value means 60) | Advanced |
| `ownership.foreignStop` | `stop` | A `merge` that changes a file another active task (running, in review or picked) has in `owned_files`: `stop` stops it with exit 4 (`--allow-guard` goes past it once, logged as `guard-overridden`), `warn` prints a `WARNING ownership` block in the merge output and the merge goes on. `receive` names such files either way (the `OWNERSHIP` line). `ownership.sharedPatchCollides` decides only whether the task's own `shared_patch` covers such a file. `warn` is a weakened guard | Advanced |

<!-- settings-table:internal-push:end -->

### Private and sharing

<!-- settings-table:internal-private:start -->

| Key | Default | Used for | Marks |
|---|---|---|---|
| `share.include` | `["queue.json", "plans.json"]` | The data folder files that are shared. The time log, missions and prompt files, reports, transcript extracts, the owner's answers and questions, locks, the gate evidence, the board key and setup-tips.json can never be listed; such an entry is refused with the reason | Advanced |
| `share.publicOk` | `false` | Written by `share on --public-ok`. Without it, the push guard refuses a commit with the shared files as soon as the repo is not known to be private (also when a private repo turned public after share on). The visibility is cached for 24 hours in `<dataFolder>/repo-visibility.json`; the push guard reads only the cache | Advanced |
| `share.trackingGuard` | `stop` | A push by the main session (and a merge) whose commits carry a data folder file, a `privatePaths` entry, or a shared file in a repo not known to be private: refused, also with share off and with no override. Always on; `warn` is ignored | Advanced |
| `privatePaths` | `[]` | Your own private folders (`"docs/internal/"`) and files. One list drives the .gitignore (setup, `doctor --fix`), the push and merge guard (a commit that tracks a file there is refused) and the cloud's hidden paths. `{ "path": "...", "read": false }` also denies the queue's agents (tracks, reviewers) a Read there; the main session is never stopped. `ravenseat private add <path> [--no-read]`, `remove`, `list` | Advanced |
| `deps.audit` | `manual` | [The dependency audit](../catalog.md#the-dependency-audit): `ravenseat catalog deps --audit` asks OSV.dev about the public packages in your lockfiles (ecosystem, name and version only) when you run it, and the Checks tab shows one card for what it found. Nothing is checked automatically. `off`: the command refuses and there is no card; it weakens no guard | Advanced |
| `deps.privateScopes` | `[]` | Names or prefixes the audit never sends (`@acme`, `github.com/acme`, `acme-*`), besides what the lockfile shows is private: workspace, `file:`, `link:`, git, a local path or another registry | Advanced |
| `deps.auditStop` | `false` | Reserved for a later step: a merge with a package that has a known high hole would stop. Not wired yet, so it does nothing today; off, since it can stop work | Advanced |

<!-- settings-table:internal-private:end -->

### Review and agents

<!-- settings-table:internal-review:start -->

| Key | Default | Used for | Marks |
|---|---|---|---|
| `planReview.mode` | `advisory` | The plan review before a risky task (a class in `planReview.classes`, or a task in an accepted sensitive zone). `block` makes an `ask` an owner question before the start (off by default, it stops work); `off` turns it off ([plan review](plan-quality.md#plan-review-before-a-risky-task)) | Advanced, Full mode only |
| `helpers.reviewer-gap.acceptance` | `true` | A task with `acceptance` criteria gets the gap reviewer at receive even while `reviewer-gap` is off, with one reason line (`acceptance: 3 criteria`); it checks each criterion MET or NOT MET. When the main reviewer runs, on any class, it answers them, so the gap reviewer comes for this only when that one does not run. A NOT MET is a normal fix round, never a stop | Advanced |
| `reviewers` | `{ "K": [], "U": [], "D": ["reviewer"], "D+": ["reviewer", "reviewer-security"] }` | Fixed reviewer agents per class after `receive` | Advanced, Full mode only |
| `review.signals` | `{ "loosening": { "enabled": true } }` (the built-ins `auth`, `secret`, `url-from-data`, `html-sink`, `loosening`) | Review signals: what the diff adds (code files only, never tests, comments or docs) lifts a reviewer in on top of the class, with one line of reason in the package. Per signal `enabled`, `reviewer`, `paths` and `words` (regular expressions, added to a built-in); a name of your own is a new signal. Switching a built-in off is a weakening. `ravenseat helpers` shows the hit rate per signal | Advanced |
| `review.packs` | `[]` | Stack packs for the review signals: ids such as `core`, `nextjs`, `prisma`. A built-in pack is read from the plugin at run time, so it follows updates; an unknown id is ignored. The Checks tab suggests them from the manifests, and `ravenseat checks packs --apply` writes them ([orchestration](../orchestration.md#stack-packs)) | Advanced |
| `receiveChecks.unregisteredQuestions` | `true` | At receive, a RESULT line with `ownerQuestions=<n>` and fewer than n questions registered by the track stops before review: one STOP line with the exact `ravenseat question` command and every card field, and a fix round as for a red done command. On although it can stop a merge: off, a free-text question reaches the owner with no context and no recommendation. Off (and for a PARTIAL delivery): one NOTE and a marked card | Advanced |
| `decisionSignals.enabled` | `true` | Decision signals at receive, read from the diff (no tokens, never a stop): a new package (npm by name, other manifests "changed"), a migration or schema file, at least 3 deleted non-test files, and unstated choices (300 changed lines without Assumptions, or owner question text with `ownerQuestions=0`). A signal no owner question names is "not asked". One `SIGNALS:` line, `decision_signals` on the task, one `signal` time log row per delivery and an entry in [Decided for you](plan-quality.md#decided-for-you) | Advanced |
| `adversarialReview.enabled` | `false` | The [external review](checks-and-gates.md#external-review-of-the-base-branch). Every few commits, one or two agents that did not build the work read what is new on the base branch with fresh eyes, one more checks what they found against the code, and you get a short verdict and one list. Each review costs one or two agent runs, one more when there are findings, and one or two wake-ups. It never stops a merge, a start or a push and takes no track slot. `ravenseat xreview now` starts one by hand, also when this is off | Advanced |
| `adversarialReview.everyCommits` | `20` | How many new commits on the base branch, merges included, start a review: 1 to 500. The count starts at the present tip the first time, and again when the base branch is rewritten | Advanced |
| `adversarialReview.agents` | `["claude"]` | One or two of `claude`, `codex` and `antigravity`. With `codex` the code is sent to OpenAI, with `antigravity` to Google; `claude` stays with the provider of your session when it leads the queue, else the code is sent to Anthropic. OpenCode (opencode), Grok (grok) and an agent of your own can be named too, and are only used then: the code goes to the provider of OpenCode's model, to xAI, or to the company your own agent uses. They have no sandbox and are told to change nothing. With none chosen it is one of another provider than the one that built the code, and turning the review on says which ([Who](checks-and-gates.md#external-review-of-the-base-branch)). Files under `privatePaths` are left out of the package and secrets are masked, but the `codex` read-only sandbox can also read other files on your machine, `.env` files and `privatePaths` too. `antigravity` runs with full access and is told to change nothing: an instruction, not a block | Advanced |
| `architectureRules` | `[]` | Short rules copied into every mission | Advanced |
| `attempts.reservationTtlMin` | `30` | A start reservation with no start for this long counts as expired | Advanced |
| `review.signals.loosening.enabled` | `true` | A delivery that makes a gate, check or guard less strict lifts `reviewer-security` in (a review signal, see `review.signals`): in a file whose name holds `gate`, `guard`, `check`, `policy`, `allow` or `verify` (or a file `gates.quick` or `gates.full` runs), a removed guard line (if, throw, return false, exit(1)) not added back, a changed comparison or limit (not `==` to `===`), an added allow-list entry, or a new early return or skip. A path alone never hits; comments, renames and tests do not count. Each hit names `file:line` and the rule in the package (up to three). `review.signals.loosening.paths` and `.words` (more guard-line words) extend it. Costs one security review only when it fires, stops nothing. Off is a weakening | Advanced |
| `review.catchableBy` | `false` | Each reviewer prompt gets one neutral line asking for `catchable_by: gate\|probe\|test\|instruction\|no` at the end of every H and M `FINDING` line (what could have caught it before review); the value is stored on the finding log row, as an imported review's is. A missing field is one warning line at merge, never a stop. Off by default since it costs a few tokens per finding; off, the prompts are unchanged byte for byte. Gate, probe, test and instruction feed the proposals (`learning.proposals`) | Advanced |
| `adversarialReview.confirmed` | `propose` | What a finding becomes when the helper that checks it confirms it ([The check](checks-and-gates.md#external-review-of-the-base-branch)). `propose`: a proposed task, and one yes takes the whole list. `auto`: an approved task with the severity the helper gives, but one that needs a choice of design, architecture or security, or names a protected path, is still proposed. One the helper would wait with or drop makes no task. Weakens a guard: with `auto`, tasks and the tokens they use start on the word of one agent, and doctor reports it | Advanced |
| `adversarialReview.starts` | `[]` | What else starts one, each on its own and also when the count of commits is off: push (the commits to push), plan (a plan whose text changed), investigation (the report of a class U task) and dplus (a delivered class D+ task). One at a time: a start that comes while a review runs waits for it. Empty: none. | Advanced |

<!-- settings-table:internal-review:end -->

### Scope and catalog

<!-- settings-table:internal-scope:start -->

| Key | Default | Used for | Marks |
|---|---|---|---|
| `scopeNotes.drift` | `true` (Lite mode: `false`) | Drift in numbers at `receive`, one `NOTE` line beside the [reuse and scope notes](checks-and-gates.md#reuse-and-scope-notes) (a name the base already defines, a new folder, a second package for the same job), which are always on; nothing stops. `false` turns the count off; it weakens no guard. Off in Lite mode, where a task names no files, so every changed file would count as outside it | Advanced |
| `scopeNotes.ignoreNames` | `[]` | Names the reuse note never reports (on top of `main`, `run`, `setup` and a few others) | Advanced |
| `scopeNotes.driftGap`, `scopeNotes.driftGapFiles`, `scopeNotes.driftGapShare` | `false`, `4`, `40` | Opt-in (V6): receive adds the gap reviewer when at least `driftGapFiles` (1 to 100) changed files and over `driftGapShare` % (1 to 99) of them lie outside the task's files and reads. Costs one reviewer run when it fires; never for a task that names no files | Advanced, Full mode only |
| `scopeNotes.driftWarn` | `false` | Opt-in (V7): one note per file to a track while it writes outside its files and reads, never a denial | Advanced, Full mode only |
| `catalog.index` | `false` | [The code index](../catalog.md#the-code-index-and-catalog-find): an index of the code's exports (JS/TS), built at receive and for each mission and cached by file sha in the data folder. The excerpt then gets the helpers tagged `@shared` in the task's folders, and the review package the new names close to an existing export (V1b). `ravenseat catalog find` works without it. Off by default; it stops nothing either way | Advanced |
| `catalog.checks` | `true` | [Check rules](../catalog.md#check-rules): receive runs the `check` rule of each design choice against the delivery's added lines in its `paths`. An accepted choice gives a `CATALOG` line, a line in the review package and a record on the task; a proposed one a `NOTE` only. Stops nothing; nothing without a `check` field. `false` turns the rules off and weakens the protection | Basic |
| `catalog.checkStop` | `false` | An accepted choice with `mode: stop` stops `merge` (exit 1) when its rule matches the merge's diff; `merge <id> --allow-catalog` on the owner's word, logged as `catalog-overridden`. Off by default, since it can stop work: a stop rule is then a warning | Advanced |
| `catalog.captureAnswers` | `explicit` | [Owner answers into the catalog](../catalog.md#from-an-owner-answer-to-a-design-choice): `explicit` lets `resolve --keep` and "Keep as design choice" in Decisions turn an answer into a proposed design choice, which you accept yourself. `suggest` also marks the questions that read like a lasting rule (and `resolve` prints the line to keep one); it can be noise, so it is not the default. `off`: never, and `catalog propose` refuses too. Nothing is ever accepted by it | Advanced |

<!-- settings-table:internal-scope:end -->

### Board and advice

<!-- settings-table:internal-board:start -->

| Key | Default | Used for | Marks |
|---|---|---|---|
| `board.timeline` | `true` (Lite mode: `false`) | The Timeline tab: what finished in the last 6 hours (one button shows the whole last day) and what runs now, then the schedule (`ravenseat schedule`) as rough bars per focus step or project, with a now line, a table view and the tasks that cannot start; read only (see board.md, Timeline) | Advanced |
| `limits.autocompact` | `true` | Claude Code compacts the orchestrator session itself and the queue continues | Advanced, queue.json |
| `ownerQuestions.reminder` | `ladder` | `ladder`: each owner question in full once (again after compaction, on new facts or when asked), later rounds one line `N waiting on you: <ids>, I recommend ...`; `full`: in full every round; `off`: no reminder line. It stops nothing and saves tokens | Advanced |
| `ownerQuestions.ack` | `off` | A receipt line (received, and what happens with it) for each message from you, in one of four modes. `off`: no receipt rule. `receipt`: code itself shows you one line, a check mark and the time (`✓ Message received 18:42`), when a message you sent while the session was working comes in, which is at the next pause between tool calls; an idle session gives none because the answer comes at once. In both cases the session is told to give you one short reply and end its turn there, while agents and merges go on in the background and start the next turn; when nothing runs in the background, or the answer needs a lookup, it does that step first. Nothing is denied. In the desktop app a message to an idle session can come without this instruction. `remind`: your message comes with a reminder in the main session's context (`hook-context.mjs`) to start the answer with that line; no tool call is ever denied, so it costs no extra model round. `strict`: the main session's first shell or agent call gets a note to write the line (OWNER-ACK in `hook-owner-first.mjs`), one extra model round per message. `true` in an old config means `strict`, `false` means `off`. Queue steps wait for an answer to your message in every mode (OWNER-FIRST). `RAVENSEAT_OWNER_ACK=off`, `remind`, `strict` or `receipt` (`on` = `strict`) overrides it | Advanced |
| `ownerFirst.enabled` | `true` | OWNER-FIRST (`hook-owner-first.mjs`): a queue step (fill, start, merge, receive, resume, approve, triage, batch pack, wait) or a track, reviewer or triage start in the main session is denied while a message from you has no answer. The deny names the one next step (write the answer in plain text, then run the step once) and ends with `I held queue steps until you get an answer (ownerFirst.enabled on). To change it: ravenseat settings set ownerFirst.enabled off.` `false` lets queue steps run on; `RAVENSEAT_OWNER_FIRST=off` still turns it off too (and OWNER-ACK with it) | Advanced |
| `ownerQuestions.popup` | `false` | `false`: an `AskUserQuestion` popup in the main session of a queue project is denied, and the question is asked in the chat with `Recommend: X` instead; the deny ends with `I asked in chat instead of a popup by default (ownerQuestions.popup off). To change it: ravenseat settings set ownerQuestions.popup on.` `true`, or `ownerFirst.enabled` `false`, lets the popup run; `ownerQuestions.mode` `dialog` does not. Subagents and projects without a queue are never denied | Advanced |
| `communication.mode` | `coworker` | How the orchestrator writes to the owner: the style lines in the project's `CLAUDE.queue.md` ("Orchestrator rules"). `engineer`: answer or verdict first, length by kind, plain words, measured vs assumed, recommendation first, push back once with evidence; `coworker` adds one voice line (a calm coworker, dry humor used sparingly, never in warnings or questions); `default`: no style lines (0 tokens). `ravenseat settings set communication.mode <v>` rewrites the copy at once. On by default by owner decision (about 150 always-loaded tokens); it stops nothing | Basic |
| `board.port`, `board.title` | `2000`, `Queue board` | The board's local port and title | Advanced |
| `board.hideKey` | `true` | The board opens itself in your browser with its key and prints the link without it (`ravenseat board open` opens it again); a write without the board's Origin is refused. `false` prints the link with the key, as before, and is a weakened guard (see board.md) | Advanced |
| `board.key` | `persistent` | The board's access key. `persistent`: kept in `<dataFolder>/board.key` and reused on the next start, so open tabs keep working after a restart; the guards stop a guarded agent from writing it, and from reading it with Read, Grep or a shell command, whatever `guards.secretReads` says (a script that builds the path itself is not seen). To change the stored key, delete the file and restart the board. `session`: a new key on every start (open tabs need the link again). A start with `session` or `off` deletes the stored key. `off`: no key, so any local process (an agent too) can act as the owner on the board; `ravenseat doctor` gives a WARN, and it is a weakened guard. Host and Origin checks stay on in every mode. Restart the board after a change | Advanced |
| `board.editor` | `off` | `off` keeps file paths on the board plain text. `vscode`, `cursor` or `zed` makes a file:line in a review finding, a merge conflict file and an owned file in the detail panel a link that opens it in that editor | Advanced |
| `updates.check` | `true` | Look for a newer ravenseat on GitHub at most once per 12 hours: the board shows a banner, the agent that runs the queue tells you in one chat line at most every 12 hours, the morning brief has one line, and `ravenseat show` (at most once a day per version) and `ravenseat doctor` (an INFO row) one line with the update command. `show` only reads the cache and refreshes it in the background, so it never waits on the network; the line stays out of `--json`, agents and track worktrees, CI and hooks (the morning brief on your return is the one exception). `ravenseat update dismiss` hides a version everywhere. It never stops any work, so it is on in lite as in full. The old name `board.updateCheck` still works; `DISABLE_UPDATES` and `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` also turn it off (see board.md, Update banner) | Advanced |
| `features.statistics`, `features.plugins`, `features.follow` | `true`, `true`, `false` | Modules that can be switched off: the Statistics tab, the Plugins tab (plugins that are on still run, and `ravenseat plugins` always works), and the follow-up page with its commands and lines in `show` and the pulse. Off hides them on the board (tabs, buttons, routes; see board.md, Modules); `follow*` commands answer that the module is off with exit 0. Restart the board after a change | Advanced |
| `instructionSize.mode`, `instructionSize.maxLines`, `instructionSize.maxChars` | `warn`, `200`, `40000` | Advice about the size of Claude's instructions (what loads at the start of every session, track and subagent): a doctor row, a Checks suggestion and one chat message when an always-loaded file has more than `maxLines` lines or the whole set more than `maxChars` characters. `off` turns all of it off; it is advice, not a guard, and quiet guidance hides it too. See [costs.md](../costs.md#claudes-instructions) | Advanced |
| `codeMode.policy` | `warn` | Claude Code's experimental Code Mode: `warn` = `ravenseat doctor` shows one `code mode` INFO row while `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE` is on in the environment or in `~/.claude/settings.json` (a `0` in either place keeps it off), saying that every call inside the code still passes the guards and that `ravenseat cost` counts the REPL calls apart. `off` = no row. Ravenseat only reads the flag, never sets it, and there is no deny. It stops nothing and costs no tokens | Advanced |
| `notify.enabled`, `notify.afterMin`, `notify.command` | `true`, `5`, `null` | When a dialog in the main session (a permission prompt, or Claude waiting for your input) has waited `afterMin` minutes (1 to 1440), one alert per dialog goes to the desktop and, when set, to `command` (a list: program and arguments, run without a shell, the alert text as the last argument; for example a push to your phone). The text is fixed words and minutes, nothing from the queue. Each wait is one `dialog-wait` time log row (start, end, minutes). `hook-dialog-alert.mjs`, `lib/dialogAlert.js` | Advanced |
| `issues.check.enabled` | `false` | On: after a fetch, a model reads each new issue against the code and says on the Issues page what it is and where. It can only read, in a copy of the tracked files, at most 20 issues a day. It uses your own Claude quota. Off (the default): no model reads an issue. | Advanced |
| `issues.check.trusted` | `[]` | The issue sources (`github`, or a plugin's name) whose security check you turned off, with the switch on the Issues page or `ravenseat issues security-check <source> off`. Turning it off asks once if you trust everyone who can write there; from a session it takes your yes to "Turn off the security check for github?", or a chat line with only that request, once. Their issues are then read directly: no check runs, none is marked suspicious, and Make task (`issues import --as task`) puts the issue's whole text, fetched then, in the proposed task, cut at 20 KB; when the text cannot be fetched, no task is made. The task still waits for your yes, and nothing in the text counts as it. Trust follows the source, so look again when a repo is made public. `ravenseat backup restore` does not bring this list back: choose it again. A value that is not a list trusts no source | Advanced |

<!-- settings-table:internal-board:end -->

### Cloud

<!-- settings-table:internal-cloud:start -->

| Key | Default | Used for | Marks |
|---|---|---|---|
| `features.cloud` | `false` | Tracks in cloud sessions: the Cloud tab, the cloud filter and the cloud commands (`ravenseat cloud on\|off`); off, `cloud*` commands answer "Cloud is off (features.cloud in queue.config.json)." with exit 0 | Advanced |
| `cloud.maxSessions` | `3` | At most this many cloud sessions at once (a bundle counts as one), with no upper limit of its own. They share your plan's usage limits. `ravenseat cloud set` or the gear changes this and the settings below | Advanced |
| `cloud.offerOnLeave` | `true` | The orchestrator offers `ravenseat cloud-go` once when you say you are leaving. `false` keeps it silent; the command still works | Advanced |
| `cloud.sendClasses` | `["K", "U"]` | Task classes eligible for `cloud.send: "auto"` (always intersected with `K` and `U`; `cloudSuitable` never allows `D` or `D+`) | Advanced |
| `cloud.deleteBranch` | `true` | Remove the session's branch from the remote after the merge | Advanced |
| `cloud.bundleMax` | `4` | Tasks in one session, one after another | Advanced |
| `cloud.start` | `terminal` | `terminal`: you run `ravenseat cloud-start <id>`. `routine`: `ravenseat cloud send <id>` fires a scheduled task, without a terminal | Advanced |
| `cloud.fireUrl` | `null` | With `routine`: the API trigger's URL on api.anthropic.com. The token goes in the environment variable `RAVENSEAT_CLOUD_TOKEN`, never in a file | Advanced |
| `cloudHidden` | `[]` | Paths a cloud session cannot see (missions pointing there are stopped) | Advanced |

<!-- settings-table:internal-cloud:end -->

### Plans and focus

<!-- settings-table:internal-plans:start -->

| Key | Default | Used for | Marks |
|---|---|---|---|
| `features.plans`, `features.focus` | `true`, `true` (Lite mode: `false`) | The board's Plans room (`ravenseat plan` always works) and Focus tab (`ravenseat focus` always works). The Focus tab is off in Lite mode, which has no focus steps, so it would stay empty | Advanced |
| `plans.inboxTriage` | `on-request` | When Claude writes proposals for the Inbox (`/plans inbox`): `on-request` only when asked, `idle` also when the queue has free slots (the `INBOX:` line says so; costs tokens), `off` refuses `plan propose` (sort by hand on the board). Friction: on-request leaves a captured idea waiting until someone asks; nothing applies a proposal without the owner's Accept. It stops nothing | Advanced |
| `plans.inboxAutoApply` | `false` | On: `plan propose` applies a proposal at once when it keeps a captured plan at Later and merges nothing (findings, priorities and merges still wait); `plan undo` takes it back. Friction: off means one Accept per item; on changes plans without the owner seeing them first, so it is off. It stops nothing | Advanced |
| `plans.readyCheck` | `advisory` | Setting such a plan to `ready` without a complete section: `advisory` prints one WARNING naming what is missing, `block` refuses the edit (off by default, it stops work), `off` says nothing. `plan edit <id> --skip-decision "<reason>"` records a skip and lets it through | Advanced |
| `plans.checkpoint` | `offer` | A large plan (L, XL or a sensitive zone), or the answer "smallest version first": `/add-to-queue` queues the first part and the rest waiting on one checkpoint question `CP-<plan>` (`ravenseat plan checkpoint`). It stays hidden until the first part is done, then asks Continue (the rest starts), Adjust (parked for a rewrite) or Stop (parked; you cancel). `offer` offers it per plan, `always` does it without asking, `off` queues it all startable. Friction: the rest waits for one answer, which stops work, so it is never applied without a choice ([staged queueing](../plan-register.md#staged-queueing)) | Advanced, Full mode only |
| `plans.devilsAdvocate` | `false` | On: `/plans` offers a challenger run for an XL or zone plan; it sees only the decision section and the code and adds one to three objections and the cheapest test under the section (`ravenseat plan challenge`). Friction: one agent run per use (tokens), so it is off | Advanced |
| `areas`, `projectAreaSuggestion`, `priorityRules`, `documentFolders`, `indexFile`, `planBackup` | `[{ "oid": "example", "title": "Example", "description": "Example area, give it a new name or delete it" }]`, `{}`, `null`, `["docs"]`, `docs/INDEX.md`, `null` (see `queue.config.example.json`) | Plan register structure: areas, the area link suggestion (old names modules and projectModuleSuggestion, still read; doctor names the new key in an INFO row), the priority rules, document folders, the index file and a copy script of your own for `plan backup` (see `plan-register.md`; the backup itself is `ravenseat backup` and needs no setting here) | Advanced, Full mode only |
| `links.doctor` | `true` | `ravenseat doctor` shows one INFO row `links` with counts for open tasks: dead links, anchors without a heading, gitignored sources, private links and tasks that link to a plan or sources but have nothing to read. Only when there is a finding; counts only, never content. It stops nothing, so `false` weakens no guard | Advanced |
| `planChecks.ownershipProse` | `warn` | The mission's ownership statement (`Owned files:`, `Owns:`, `Ownership:`, a line or a heading) against `owned_files`, `shared_patch` and `hotspot_patch`: a path it names that the fields do not cover, or words that are no path ("their tests"), give one line at add and start. `"refuse"` stops add with that line (a track's proposal is never stopped), `"off"` turns it off ([checks before a task starts](plan-quality.md#checks-before-a-task-starts)) | Advanced, Full mode only |

<!-- settings-table:internal-plans:end -->

### History and storage

<!-- settings-table:internal-history:start -->

| Key | Default | Used for | Marks |
|---|---|---|---|
| `stateSnapshots.enabled`, `stateSnapshots.tiers` | `true`, `["1h", "5h", "1d", "2d", "7d"]` | Rolling copies of queue.json at a few ages, kept in the data folder | Advanced |
| `store.journalRecover` | `auto` | A store commit that stopped part way: `auto` finishes it (or puts the state before it back) when a command next takes the same lock; `report` leaves it for `doctor --fix`, and a command on those files stops until then. A write never goes past a journal that can still be finished. One that cannot be finished is marked failed and not tried again; doctor names it, and `ravenseat store journal drop <id>` sets it aside | Advanced |
| `metrics.machineSampleMin` | `0` | While the board runs, a `load` row with command `sample` (free memory, CPU, running tracks) every this many minutes, for the Machine section of Statistics. `0` = off: the load rows at fill and start already answer how many tracks fit, and a sample only while the board runs has gaps. A measurement only, it never limits or stops work | Advanced |
| `history.rotateTimeLog` | `monthly` | `monthly` moves the time log to one archive per UTC month next to it on the first write of a new month; `off` keeps one file | Advanced |

<!-- settings-table:internal-history:end -->
