# Clients

**Claude Code does everything here: it leads the queue, writes code and reviews.** Codex can write code and review too, and can be set
up to lead the queue, also on a machine without Claude Code ([Start with only Codex](#start-with-only-codex)). Antigravity can take a
task of any class too, with full access to your machine, but that has not been tried in a real queue run yet.

| | Claude Code | Codex CLI | Antigravity |
|---|---|---|---|
| Lead the queue | yes | can be set up; the hooks are not checked in a real Codex run yet | off: written, not tried in a real run |
| Do a task that ends in a report (class U) | yes | yes | yes |
| Write code (class K, D or D+) | yes | yes, with full access to your machine | yes, with full access to your machine; not tried in a real queue run yet |
| Review what a track delivered | yes | when Codex leads the queue, or when you choose it for reviews, read-only | written, but the queue does not start it yet |
| Review with `ravenseat xreview` (runs only when asked, unless `adversarialReview.enabled` is on) | yes | yes | refused until it has been tried in a real session |
| What has been tried | used day to day on Windows; the test suite runs on Windows and Ubuntu | the flags, against the help of codex-cli 0.179.0; one recorded read-only turn that went well; one trial outside this adapter where Codex with full access edited, tested and committed. No failed run is recorded | the flags, against the help of agy 1.6.1; one trial outside this adapter with agy 1.6.4 and full access, where its builds finished and its hooks stopped a push. No run that Ravenseat started itself is recorded |

macOS is not tested. We have no record of a whole queue task, from `pick` to delivery, done in Codex or Antigravity. An adapter in the
code is no promise that a client works for you: start with one small task.

## Before you use another client

| | Codex CLI | Antigravity |
|---|---|---|
| Needs | the `codex` program, signed in | Antigravity, signed in |
| What is sent | the mission, and what the agent reads in the worktree, go to OpenAI. It can also read other files on your machine, as a builder and as a reviewer | the same, to Google. Without its hooks installed, no file is closed to it |
| What it can change | as a builder: all that you can, with no sandbox and no questions. Its mission tells it to stay in its worktree and never push or merge, but that is an instruction, not a block. As a reviewer: its shell commands change nothing, since its sandbox is read-only; the MCP servers in your own Codex config run outside that sandbox and can do what they always can | all that you can, with no sandbox and no questions, as a builder and as a reviewer. Its mission tells it to stay in its worktree and never push or merge, and tells a reviewer to change nothing, but without its hooks installed that is an instruction, not a block |
| First check | give one class U task the client, run `ravenseat doctor` (its `clients` row then says if the program is found), and `ravenseat pick <id>`: it prints the step to do | the same |
| Turn it off | leave `client` out of your tasks, or set it back: `ravenseat edit <id> --json '{"client":"claude"}'`. Keep `clients.codex.autoLaunch` off (the default) | the same, with `clients.antigravity.autoLaunch` |

With Claude Code leading the queue you run each such task by hand by default. With `clients.codex.autoLaunch` on, `fill` starts ready
Codex tasks of every class in the background, with full access. With `clients.antigravity.autoLaunch` on it does the same for Antigravity
tasks, through Ravenseat's own runner or a launcher of your own (`clients.antigravity.launch` or
[`tracks.launch`](headless.md#start-tracks-with-your-own-program-trackslaunch)). `clients.codex.launch` and `tracks.launch` replace
Ravenseat's own way to start Codex. When Codex leads the queue, its own tasks and reviews start by themselves, whatever the setting says.

What was sent to a provider cannot be called back. Read its terms, and keep private files out of reach first.

## Start with only Codex

You need git, Node.js, Codex and a copy of the Ravenseat repo. No Claude Code. Run these in your own terminal, not inside Codex:

1. In the Ravenseat folder: `node scripts/install.mjs --user`. It copies the plugin to `~/.ravenseat/plugin` and puts its `bin` folder
   on your PATH (`--dry` shows this and writes nothing). To update, get the new version of the repo and run it again.
2. Open a new terminal in your project, a git repo with a commit: `ravenseat setup --client codex --apply`. It writes the project's queue
   files and [three files in your Codex folder](#codex), which all your projects share. Then commit the project files and run
   `ravenseat init`.
3. Start Codex in the project from that terminal and approve each Ravenseat hook (`/hooks`). Until then nothing guards the session.

To take it away: the `--undo` line that setup printed, then `node scripts/install.mjs --user --undo` in the Ravenseat folder. A project
file changed since stays (`ravenseat init` changes `queue.config.json`), and so do your queue and the backups in the project's data folder,
with the line in `.gitignore` that keeps that folder out of git.

## Codex or Antigravity as the orchestrator

Codex needs no setting. Antigravity as the orchestrator is not finished and has not been tried in a real run yet, so it is off:
`ravenseat setup --client antigravity` shows its plan, and `--apply` writes nothing until `clients.hostSetup` is `true` (default
`false`). An `--undo` of an earlier setup always works. For both clients these are the owner's: from inside a Codex or Antigravity session, `--apply` (also with
`--undo`), `--settings`, `--claude-md`, `--overwrite`, `--update` and `--upgrade` are refused. Two checks do that, and both have a
gap, so they stop mistakes, not a session that tries to get round them:

- The hook reads the text of a command. Unusual shell spelling, a script file, or text a program builds can pass it. It also lets
  `node scripts/install.mjs <project>` without a flag through, so only the check in setup itself can stop that one.
- The check in setup itself looks at the program that started the command. When a sandbox hides that program, it cannot refuse,
  unless the queue has recorded Codex or Antigravity as its host.

The first check is the plan itself: `ravenseat setup --client codex` or `antigravity` without `--apply` writes nothing. What an
`--apply` would write, and the `--undo` that takes it back, is under [Codex](#codex) and [Antigravity](#antigravity).

## How a task reaches another client

Other coding clients run tracks or reviews through the same deliver and receive path as any task. Each client is an adapter in `scripts/orchestrator/lib/clients/<client>/`, registered in `lib/clients/index.js`.

| Client | Id | How a task runs | Status |
|---|---|---|---|
| Claude Code | `claude` (the default) | as an agent of the orchestrator (`fill`, `start`) | in use |
| Codex CLI | `codex` | `fill` starts it when Codex leads the queue or `clients.codex.autoLaunch` is on; else by hand: `ravenseat pick <id>` makes the worktree and mission and prints the `codex exec` command | writes with full access, reviews read-only; not tried in a real run through Ravenseat yet |
| Antigravity | `antigravity` | by hand: `ravenseat pick <id>` makes the worktree and mission and prints the `agy` command; `fill` starts it with `clients.antigravity.autoLaunch` on | writes with full access; not tried in a real run through Ravenseat yet |

A task names its client with `"client"` (or `"runner"`, the same field); see
[Tasks for another client](queue.md#tasks-for-another-client).

| Leads the queue | Reviews and triage can go to ([how to choose](queue/configuration.md#reviews-and-triage-on-another-client)) | Tasks and investigations can go to |
| --- | --- | --- |
| Claude Code | Claude Code; Codex when `clientRoutes` or the task names it | Claude Code; Codex by hand, or by itself with `clients.codex.autoLaunch`; Antigravity by hand, or by itself with `clients.antigravity.autoLaunch` (not tried in a real queue run yet) |
| Codex | Codex; Claude Code when `clientRoutes` or the task names it | Codex and Claude Code, both started by themselves; Antigravity by hand, or by itself with `clients.antigravity.autoLaunch` (not tried in a real queue run yet) |
## On the board

**Settings > Run & Cost > Other clients** has one block per client: installed, installed but restart needed, not
installed, or unknown (the saved PATH could not be read); whether Ravenseat's hooks are set up; how many open tasks name
it; what it can do now, read from its adapter; the switch `clients.<id>.autoLaunch` with the reason when a launch cannot
work yet; and the setup commands to copy, or while that setup is off (Antigravity) a line that it is not ready yet, with the
undo command when the hooks are set up. The board never runs them. The launcher command `clients.<id>.launch` stays a
file setting: the block shows its value and the file. Work for a client is sent to its provider (OpenAI, Google). In demo
mode the states are fixed (Codex installed, Antigravity not) and nothing on your machine is looked at.

**Add task** and the **Edit** form have a client choice once another client is installed, or used by an open task or its
switch. A class the client cannot take shows the reason next to the choice; the task can still be saved, as with
`ravenseat add`. With Claude Code (the default) a new task is class K and nothing else changes.

## Claude Code: where Ravenseat finds Claude's folder

Ravenseat reads Claude Code's folder for the transcripts (agent activity, the "reviews k/n" count on a card, the
STARTED WITHOUT AGENT check in `ravenseat show`, costs), the user settings, the memory index, the plugin list and the
setup fingerprint. It uses the first of these that is set (an empty value counts as unset):

1. `RAVENSEAT_CLAUDE_DIR`: Ravenseat's own override (tests, a sandbox).
2. `CLAUDE_CONFIG_DIR`: Claude Code's own setting. Set it where Ravenseat runs too (the terminal of the board and the
   CLI), or Ravenseat looks in `~/.claude` while Claude Code writes elsewhere.
3. `~/.claude`.

The transcripts are in `<that folder>/projects/<slug of the main tree>`; `QUEUE_TRANSCRIPTS` points at another
transcripts folder instead (it wins also when empty). The rule lives in one file, `lib/clients/claude/folder.js`
(`claudeDir`; `lib/claudeFingerprint.js` re-exports it), and `lib/__tests__/claudeFolderGate.test.ts` fails when another
source file joins the home folder and `.claude` itself. Before GitHub issue #6 the transcript readers looked only in
`~/.claude/projects`, so with `CLAUDE_CONFIG_DIR` set they found no agents.

## Codex

The adapter (`lib/clients/codex/`) is pure: it builds text and an argument list and never starts a process.

- A builder that Ravenseat starts: `codex exec --json --sandbox danger-full-access -c approval_policy=never --cd <worktree> -`, with
  the mission on stdin. It edits, tests and commits itself. Full access because Codex's own `workspace-write` sandbox closes
  `.git` on Windows, so a builder in it cannot commit.
- A reviewer, when Codex leads the queue: the same with `--sandbox read-only`, in the main folder. The sandbox covers its shell
  commands, not the MCP servers in your own Codex config. The role's own instructions (`agents/<role>.md`) come before its task on stdin, and its final message becomes the review file.
- A Codex reviewer answers by a JSON schema (--output-schema, lib/clients/codex/review.schema.json), and Ravenseat writes the lines of the review from it. A review the queue cannot read, from any client Ravenseat starts, is asked for once more; still wrong, it counts as missing.
- A run that ends without a final message, with an exit code other than 0, signed out or without quota is never taken as done.
- The model of a task is passed on, except a Claude name (`opus`, `sonnet` and the like): then Codex uses your own default.
- The command `pick` prints: `codex exec --sandbox danger-full-access -c approval_policy=never --cd <worktree> --output-last-message '<scratch>/<id>/a<N>/track-result.md' '<prompt>'`.
  The prompt is built from the mission descriptor: it names the track and the mission file, and asks for the whole report
  as the final message with the RESULT line first; Codex writes that message to the report file.
- Why that command names the mission file and does not pipe it: PowerShell has no `<` redirect, and a mission is often longer than a
  command line. The command is one line that quotes the same way in bash and PowerShell (single quotes); a path with a
  single quote, or a curly single quote (PowerShell ends a quote at those too), gets the argument list printed instead.
  A path with a backslash is always quoted, since bash drops an unquoted one (`C:\x\y.md` would become `C:xy.md`).
- Run it in bash or PowerShell, not cmd: cmd takes single quotes as text and `<scratch>` as a redirect. The printed
  line says so.
- Capabilities: `sandbox` no (a builder has full access), `resume` no (a fix round is a new run), `usage` no (cost is not
  measured), `hooks` no (the queue does not count on its hooks in a `codex exec` run), `cloud` no. A Codex
  session that hosts the queue gets the queue's guards as hooks (next).

**Checked:** the flags match `codex exec --help` of codex-cli 0.179.0 (2026-12-27). With another version, check them again
first. The texts that tell signed out and out of quota apart are read from that program, not from a failed run. The facts live
in `lib/clients/codex/facts.js`.

**Codex as the host:** `ravenseat setup --client codex` shows what it would change in the Codex folder (`CODEX_HOME`, else
`~/.codex`) and writes nothing. With `--apply` it writes:

- the queue's guards in `hooks.json`. Your own entries stay, and the entries of an earlier Ravenseat plugin folder are replaced;
- the orchestrator instructions, in a marked block at the end of `AGENTS.md` (of `AGENTS.override.md` when Codex reads that one).
  Codex reads them in every project;
- the command rules in `rules/ravenseat.rules`: `ravenseat` may run, `ravenseat heavy` and `bisect` ask, `git push --no-verify` may not. A rule
  file from before this version forbids every `git push`: run the setup with `--apply` again;
- in a project without a `queue.config.json`, the queue's own files as well: the config, `CLAUDE.queue.md`, the templates in `docs/queue/`
  and lines in `.gitignore`. Nothing goes in `.claude/`.

The old files are kept in `<data folder>/codex/backups/<id>/`, and `--undo <id> --apply` instead of
`--apply` puts back every byte, except in a project file that was changed after the setup (that one stays) and
the data folder's line in `.gitignore`. Codex runs no hook you have not approved: approve them in Codex (`/hooks`), again after a plugin update, and
until then nothing guards the session: the rule file stops only a push that starts with `git push --no-verify`, not one with that
option later in the line. The file, its format and the rules are NOT VERIFIED in a real Codex run
(`lib/clients/codex/facts.js` HOOKS).

**A push from Codex:** your "push" in the chat, or your yes to a question that names the push, lets one plain
`git push <remote> <name>` through for the base branch, a tag whose commit is on it, or a `batch/` branch of the CI proof. Any other
branch is refused with your word too: push it from your own terminal, or name it in `push.allowBranches`, and then your "push" lets it
through. Codex's hook checks the push, and so does git's own `pre-push`, which reads the same chat. Without your word in a chat that
can be read, the push is refused with the reason, and you push from your own terminal. When the hook or the `pre-push` cannot read the chat and
`push.mode` is `owner`, it lets an ordinary push to the configured `remote` (`origin` by default) through with one line that says so, but
not while the base or its recorded `ravenseat prepush` run is red; a missing run, or a missing full gate that `push-check` asks for, is
only named in that line. A push to any other remote needs your word. The hook's secret scan, private files and branch rules hold as before. With
`CODEX_HOME` set to another folder that is every time, since Ravenseat looks for the chat only in `~/.codex`: the `pre-push` then
lets an ordinary push out even after your "no" in the chat, and from a `codex exec` session too. A `codex exec --ephemeral` run has no
readable chat at all, so both the hook and the `pre-push` let its ordinary push go on with that line; a normal `codex exec` whose
file can be read is still refused. One that overwrites or
deletes something on the remote is refused there with your word too. In the other modes a push that the mode holds stays held, in the hook too. The
`pre-push` does not compare your word with what is pushed: a push from a script that the hook does not see can go out while your word is
still fresh, also to another branch.

**How your yes is recognised in Codex:** Ravenseat takes your yes from what you type in the Codex chat, read from Codex's own session
file, and that covers normal use. It is not a proof of identity: a program that types in your terminal or edits that file could look
like you. When git's own check cannot read the chat, an ordinary push still goes out with a line that says so, and a forced one does
not. Until you have approved the hooks once, a Codex agent can also push without your word. If a yes of yours is not recognised, answer
on the board, or push from your own terminal.
The chat is the terminal, the desktop or the phone. A prompt given on the command line (`codex "<text>"`) counts like typed text, also
when a program gives it. A message sent with `codex queue` to an idle session does not count as yours, and after one your earlier yes
no longer counts either, except after the queue's own fixed wake message; for one sent while a turn runs this is not measured.

With `push.mode` `threshold` or `per-merge` the mode is your word, as in Claude Code: a push of the base branch that `ravenseat
push-check` does not block goes out with nothing from you in the chat, in `threshold` once the batch is large enough, and with the
CI proof on so does a `batch/` branch. Every other push still needs your word. A red gate, or a missing one that is required, or a
config that cannot be read means the mode opens nothing.

The guards (`lib/clients/codex/policyCodex.js`) give a Codex session the answers an Antigravity one gets (next section), except that no agent reads the logins Codex keeps (`auth.json`, `.credentials.json`) or changes Codex's own setup. They stop mistakes; they
are no sandbox, and the head of that file lists what they do not see.

Project folder: a hook or command started outside a git folder finds the project through `RAVENSEAT_PROJECT_DIR` first,
then `CLAUDE_PROJECT_DIR`; one that names no git folder is skipped. A set `RAVENSEAT_PROJECT_DIR` wins without a message
when the two name different projects, so unset an old one.
Codex can also review through `ravenseat xreview`, whoever leads the queue.

## Antigravity

The adapter (`lib/clients/antigravity/`) is pure as well: it builds a dispatch intent and never starts a process,
registers a hook or writes a file.

- `pick` prints (and `resume` for a fix round) one command to run in the task's worktree, in bash or PowerShell, not cmd:
  it is `agy --dangerously-skip-permissions --add-dir <scratch> --output-format stream-json -p '<prompt>'`. The prompt names the
  mission file and tells the agent to change files, run the checks and commit itself. The report starts with the RESULT
  line, with the attempt id when `pick` reserved one. A run with a denied tool is never taken as done, also when agy exits with 0.
- Hooks: `ravenseat setup --client antigravity` shows the plugin it would install in `.agents/plugins/ravenseat`
  (`--scope global`: in `~/.gemini/config/plugins`), and `--apply`, once the setup is turned on, installs it with a
  backup and an `--undo`. Its hooks then ask Claude's own write, push and read guards (`policyAntigravity.js`). A conversation the queue started, or any
  one in a folder under `.claude/worktrees` (your own worktrees there too), gets a queue agent's answers, by the rules of the
  project above that folder. So does one in a worktree elsewhere that is on a queue branch or detached. So does a
  subagent (a `rootConversationId` that is not its own id). Any other one in the project is the orchestrator, also a
  queue role you start by hand in the main tree (next point). Outside a queue project every call passes, except a file
  path the hook cannot read safely (a colon, or a trailing dot or space). Setup refuses when the policy host does not load.
- What the orchestrator may do there: ordinary commands pass, also with a pipe or the output in a file, and so does its
  own `ravenseat gates --full --evidence`. Always denied, whatever the approval settings say:
  - a push that is not one plain `git push <remote> <name>` (see "A push from Antigravity" below): `git lfs push`, a git command
    git does not have, which can be an alias for one, one typed into a running program, and a line the guard cannot read that looks
    like one, also with `push.unreadAsk` off. A builder, a reviewer and a subagent never push;
  - an owner value (`--by owner`, `--set-by owner`) or an override (`--allow-guard`, `--i-understand`) without your yes to that
    step in the chat (see "How your yes is recognised in Antigravity" below), and a `ravenseat` call of a builder, reviewer or subagent with a word only known when it runs (a variable, a substitution). The session you lead the queue from is not refused that, also not `--by $W`, so there the hook is no proof that you answered. A text with a `$` goes in single quotes;
  - a write or a redirect into the queue's own files (`queue.json`, `gate-evidence.json`, the owner log and the like) or a
    control file, and the reads named under "Private files" below;
  - any other command that names one of the queue's own files. Read them with `cat`, `type`, `head`, `tail`, `less`, `wc`,
    `ls`, `dir`, `stat`, `grep`, `rg`, `findstr`, `jq`, `Get-Content`, `Select-String`, `Get-Item`, `Test-Path`, or `git diff`,
    `log`, `show` and `status`, as one plain command: the reader is the first word, and its output goes only to `head`, `tail`,
    `wc`, `grep`, `sort`, `uniq`, `jq`, `Select-Object`, `Select-String`, `Measure-Object`, `ConvertFrom-Json`, `Format-List`,
    `Format-Table` or a file of your own. `python`, `node`, `sed` and the rest are denied there, also when they only read.
    So is a reader written with a path or `.exe` (`/usr/bin/grep`, `rg.exe`), `Git` with a capital, and git with a
    global option other than `-C`, `-P` and `--no-pager`: write the plain name.
    So is a read inside a substitution (`N=$(jq length data/queue.json)`), parentheses, a block or a loop, and any such line with
    a variable, an assignment, an alias or a comment on it, or with a quote that bash and PowerShell end in different places.
    A name that is only text is no use of the file: the `-m` message of `git commit`, `tag`, `merge` or `stash`, the text of a
    `ravenseat` call, the `-t` of a `vitest` or `jest` run, and the pattern of a search by its plain name (`rg "queue.json" src`).
    - The run may stand behind `timeout`, a variable, `node`, or `npx`, `npm`, `pnpm`, `yarn` or `bun` with a folder or workspace
      flag (`pnpm --filter web`, `npm --prefix web`, `yarn workspace web`), a common flag without a value (`npx -y`, `pnpm -r`), one
      `exec`, `run`, `dlx` or `x`, and `cross-env`. In any other form (`npx dotenv vitest`, `yarn workspaces foreach`, `node --import`,
      `npx --cache x vitest`: write it as `--cache=x`; so may `--loglevel`, `--reporter`, `--color` and the folder, workspace
      and package flags, but no other flag with a `=`, such as `--script-shell=x`) a `-t` that names one is refused. So it is after `-p x`, and
      `--package x` for `pnpm`, `yarn` and `bun`, when `x` is not `vitest` or `jest`; `npx -p x` is fine. The word `vitest` or
      `ravenseat` later in another program's line changes nothing.
    - The search may have plain flags, such as `-l`, `-n`, `-i`, `-r` for grep (`-rn` too), `/i` for findstr and `-SimpleMatch` for
      Select-String, and these with a value: `-m`, `-A`, `-B` and `-C` with a number (`grep`, `rg`, `git grep`), `-g`, `--glob`, `-t` and
      `--type` (`rg`), `--include` and `--exclude` (`grep`). The value is no pattern, so one that names a queue file counts. With any
      other flag, before or after the pattern (`-e`, `--file=x`, `-nA1`, `/c:x`), every word counts, so it passes only as a plain
      read (`grep -e "queue.json" a.md | sort`, not into `xargs`).

    What `ravenseat bisect --cmd` runs is no text. A text with an escaped quote in it passes only in a plain
    `git commit` or `ravenseat` call, with no `git -c`, variable or other program in front. Put such a text in single quotes:
    a backtick or a `$` in double quotes is refused there.

  A line run through `ravenseat heavy` is judged by the command it runs. A subagent gets these denies too, on top of a queue
  agent's rules.

  What asks you in Claude's main session is a deny here, for example a deploy command, a GitHub write, or a shell line whose
  program or target file is a variable (`$f.Name` as a command, `> $file`): do that step from your own terminal or on the
  board. `guards.unreadCommand` is followed as you set it. Accepted limit: this is a guard against mistakes, so a push written in an unusual way (built
  from variables, in a script file, through `xargs`) can pass, and so can a write of a queue file whose name is not in the
  line (a glob of only stars such as `*.json`, a glob outside a search, a script file, a list of names saved in a file). Some lines that name one can pass too: a commit message or
  `ravenseat` text with a backslash before a quote, which PowerShell ends earlier than bash; a text in single quotes run
  by `cmd`, which does not read them as quotes; a message or text whose command prints it into a pipe
  (`git commit -m "..." | xargs ...`); a search with a pattern flag, or another word before the file, that is only known when
  the line runs (a variable, a substitution, a brace list, an unquoted `*`), or with a long dash, which PowerShell reads as a plain
  one, so that the file is taken for the pattern; and a program or an npm script of your own that is called
  `vitest` or `jest`.
- **A push from Antigravity:** the rules are those of "A push from Codex" above, `push.mode` too, with the Antigravity chat as the
  one that is read. Your "push", or your yes to a question that names the push, lets one plain push through; without it in a chat
  that can be read, the push is refused and the refusal says how to give it. When the chat cannot be read, an ordinary push to the
  configured `remote` goes on. Antigravity has no place for a message beside a call that passes, so the hook writes its line to
  stderr, where you may not see it; git's own `pre-push` prints the same line once Antigravity is the recorded host. Not tried in
  a real run yet.
- **How your yes is recognised in Antigravity:** Ravenseat takes your yes from what you type in the Antigravity chat, in the
  desktop app or the terminal, read from Antigravity's own file of the conversation the command runs in. It opens the step it
  answers. Builders, reviewers and subagents never count as you, and a yes in another conversation opens nothing
  here. Text in a tagged block that Antigravity adds to your message, such as an attached file, is never yours; what you typed
  before the first block and after the last is, and text between two blocks is not read. When the file cannot be read or does not show who wrote a line, answer on the board or in your own terminal, as before.
  With the hooks installed, the file tools do not write in the folder that file lies in (`.system_generated`); the rest of the
  conversation's folder is free. It is not a proof of identity: a program with an open shell can edit that file, and a
  conversation an agent starts on its own with `agy -p` counts the prompt it was given as typed text. The same holds for a
  conversation of yours that a program resumes with `agy -p`: its prompt looks like a line you typed there. With `approvals.ask`
  on, no yes in the chat counts. Not tried in a real run yet.
- Full access, for every task. In one trial with agy 1.6.4 the hooks ran and stopped a push; whether they fire
  inside its subagents and in a builder's worktree is not measured yet. A builder is a run of its own, never a subagent. A reviewer is the same command, told to only
  read (an instruction, not a block); the queue does not start one yet.
- An agent the session starts with `invoke_subagent` has write tools off, and no search, list or shell tool: it reads files by path
  (`read_file`), and the printed line says so. Seen with agy 1.6.0 on 2026-12-19 (`READ_ONLY_SUBAGENT_TOOLS` in
  `lib/clients/antigravity/facts.js`).
- Private files: with the hooks installed, `read_file` and `read_resource` are denied a `privatePaths` entry with
  `"read": false` and the stored board key, for the orchestrator and for queue agents, and secret files such as `.env`
  when `guards.secretReads` is `block`. A shell line that reads the board key or such a secret file is denied too; only a
  `privatePaths` entry is still open to the shell. While `queue.config.json` does not parse, these two tools read only that file,
  since the private paths are not known. The hooks have not been tried in a real run (above). `read_file` also reads outside the active workspace (the main tree, `.git`), so without the hooks
  nothing is closed. Keep such files out of reach until then.
- A fix round: `resume` prints a new hand run with the round's mission (the line above). Only when `resume` can name
  the agent that delivered does it print a `send_message` line to continue that agent instead (`continueLine`). That
  agent still has write tools off, so it can correct its report (class U) but not fix code; ignore "commit" in the brief
  then, and give a fix that changes code to the new run.
- The orchestrator's own same-turn lines keep the intent as JSON (`Antigravity dispatch intent {...}`), since the
  queue reads them back.
- Capabilities: `sandbox` no (the `agy --sandbox` form is not the registered one), `resume` yes (the `send_message`
  line above), `usage` no, `hooks` no, `cloud` no.

**To be checked:** only the CLI flags and the tool lists have been checked against a real Antigravity (agy 1.6.x,
2026-12-19); what is still unverified is listed in the adapter's `readiness` and the facts in `lib/clients/antigravity/facts.js`.
