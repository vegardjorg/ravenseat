# Clients

**Claude Code does everything here: it leads the queue, writes code and reviews.** Codex and Antigravity can do all three as well,
with full access to your machine: in one trial each of them ran a small queue alone, from takeover to merge. To use Ravenseat on a
machine without Claude Code, see [Start with only Codex](#start-with-only-codex) or
[Start with only Antigravity](#start-with-only-antigravity).

| | Claude Code | Codex CLI | Antigravity |
|---|---|---|---|
| Lead the queue | yes | yes, tried in one small queue ([what was tried](#codex)) | yes, tried in one small queue without its window; [set up with one command](#codex-or-antigravity-as-the-orchestrator) |
| Do a task that ends in a report (class U) | yes | yes | yes |
| Write code (class K, D or D+) | yes | yes, with full access to your machine | yes, with full access to your machine |
| Review what a track delivered | yes | when Codex leads the queue, or when you choose it for reviews; read-only where its sandbox starts ([Codex](#codex)) | when Antigravity leads the queue, or when you choose it for reviews (tried in a small project, 28 December 2026); told to change nothing, an instruction and not a block |
| Review with `ravenseat xreview` (the external review; runs only when asked, unless `adversarialReview.enabled` is on) | yes | yes | yes, tried twice; told to change nothing, an instruction and not a block |
| What has been tried | used day to day on Windows; the test suite runs on Windows and Ubuntu | one live round on Windows with codex-cli 0.179.0 as the only client: small tasks built, reviewed and merged, with one fix round and one restart ([what was tried](#codex)) | one live round on Windows with agy 1.6.4 as the only client: three small tasks built, reviewed and merged, with one fix round and one restart ([what was tried](#antigravity)) |

OpenCode and Grok can also build, review and do triage when you choose them, but neither has been tried with the real program yet:
see [OpenCode and other ACP agents](#opencode-and-other-acp-agents) and [Grok](#grok).

macOS is not tested. Codex and Antigravity have each led one small queue, not a long day of work. An adapter in the
code is no promise that a client works for you: start with one small task.

## Before you use another client

| | Codex CLI | Antigravity |
|---|---|---|
| Needs | the `codex` program, signed in | Antigravity, signed in |
| What is sent | the mission, and what the agent reads in the worktree, go to OpenAI. It can also read other files on your machine, as a builder and as a reviewer | the same, to Google. Without its hooks installed, no file is closed to it |
| What it can change | as a builder: all that you can, with no sandbox and no questions. Its mission tells it to stay in its worktree and never push or merge, but that is an instruction, not a block. As a reviewer: its shell commands change nothing, since its sandbox is read-only (where that sandbox does not start it has full access and is told to change nothing, see [Codex](#codex)); the MCP servers in your own Codex config run outside that sandbox and can do what they always can | all that you can, with no sandbox and no questions, as a builder and as a reviewer. Its mission tells it to stay in its worktree and never push or merge, and tells a reviewer to change nothing, but without its hooks installed that is an instruction, not a block |
| First check | give one class U task the client, run `ravenseat doctor` (its `clients` row then says if the program is found), and `ravenseat pick <id>`: it prints the step to do | the same |
| Turn it off | leave `client` out of your tasks, or set it back: `ravenseat edit <id> --json '{"client":"claude"}'`. Keep `clients.codex.autoLaunch` off (the default). If Codex is chosen for Build, Investigate or Spare, take that back too (Spare in the same way): `ravenseat route build standard` and `ravenseat route investigate standard` | the same, with `clients.antigravity.autoLaunch` |

With Claude Code leading the queue you run each such task by hand by default. A client chosen for Build
or Investigate (`ravenseat route`, or the Routing tab) runs the tasks that name no client by itself, with full access. With `clients.codex.autoLaunch` on, `fill` starts ready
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
3. Start Codex in the project from that terminal with ravenseat open-codex, so the queue can wake it when a wait ends (plain codex works too, but then it keeps its turn open while it waits), and approve each Ravenseat hook (`/hooks`). Until then nothing guards the session. A new Codex asks three things at its first start:
   - "Trust this folder?": choose "Trust and continue" for your own project.
   - "Hooks need review": choose "Review hooks", see that the command names `bridge.cjs`, and press `t` for each (or `t` in the list for all).
   - "Set up the Codex agent sandbox" (Windows): choose one, with or without Administrator, if reviewers are to run in a read-only sandbox. With none they run with full access and are told to change nothing. Which of the two serves reviewers best has not been tried.

To take it away: the `--undo` line that setup printed, then `node scripts/install.mjs --user --undo` in the Ravenseat folder. A project
file changed since stays (`ravenseat init` changes `queue.config.json`), and so do your queue and the backups in the project's data folder,
with the line in `.gitignore` that keeps that folder out of git.

## Start with only Antigravity

You need git, Node.js, Antigravity (the `agy` program, signed in) and a copy of the Ravenseat repo. No Claude Code. Run these in your own terminal, not inside Antigravity:

1. Install Ravenseat as in step 1 for [Codex](#start-with-only-codex).
2. Open a new terminal in your project, a git repo with a commit: `ravenseat setup --client antigravity --apply`. It puts Ravenseat's plugin
   with its hooks in `.agents/plugins/ravenseat`. The files there name folders on your machine, so a `.gitignore` inside keeps them out of git.
3. `ravenseat init`. It makes the queue and `queue.config.json`; without that file the hooks stay off. Then commit what init changed.
4. Start `agy` in the project and ask it to take over the queue.

Have you committed that folder before? Run step 2 again, then `git rm -r --cached .agents/plugins/ravenseat`, and commit. The files stay on your disk.

To take the plugin away: the `--undo` line that setup printed.

## Codex or Antigravity as the orchestrator

Both are set up with one command and no setting: `ravenseat setup --client codex --apply` or
`ravenseat setup --client antigravity --apply`. `clients.hostSetup` is a retired setting: an old config may still have it, and it is ignored.

**What Antigravity's hooks cover:** file writes, shell commands, pushes and reads of private files, in the session, its subagents and
its reviewers. Each builder Ravenseat starts gets the same hook files in its worktree, where git does not see them. An `.agents` file
your project has committed is never changed. When the files cannot be placed, the builder starts anyway and one line says so.

**What they do not cover:** they read the text of a command, so they stop mistakes, not a program that tries to get round them. A
builder you start by hand has them only when its folder has `.agents`, and a setup with `--scope global` is not copied to builders.
Without the hooks a builder has its instructions and git's own check of a push.

For both clients these are the owner's: from inside a Codex or Antigravity session, `--apply` (also with
`--undo`), `--settings`, `--claude-md`, `--overwrite`, `--update` and `--upgrade` are refused. Two checks do that, and both have a
gap, so they stop mistakes, not a session that tries to get round them:

- The hook reads the text of a command. Unusual shell spelling, a script file, or text a program builds can pass it. It also lets
  `node scripts/install.mjs <project>` without a flag through, so only the check in setup itself can stop that one.
- The check in setup itself looks at the program that started the command. When a sandbox hides that program, it cannot refuse,
  unless the queue has recorded Codex or Antigravity as its host.

The first check is the plan itself: `ravenseat setup --client codex` or `antigravity` without `--apply` writes nothing. What an
`--apply` would write, and the `--undo` that takes it back, is under [Codex](#codex) and [Antigravity](#antigravity).

**The queue's backup follows the leader:** with ravenseat backup on, the leading session starts a due backup whichever client leads. Setup offers it once, as recommended, for all three clients. Under Claude Code and Codex, pulse-check, fill, receive and merge start it in the background. Antigravity ends what a command started when the command ends, so there ravenseat wait carries it, and pulse-check runs it itself, for at most 60 seconds, after two missed intervals.

### When Codex and Antigravity compact

A shorter conversation costs less per turn, so a session that runs the queue is compacted before its window is full.
**Codex, at 200,000 tokens:** `setup --client codex --apply` writes `model_auto_compact_token_limit = 200000` as the first line of the project's
`.codex/config.toml`; Codex reads it once you have trusted the project. Change the number there. A limit you have set yourself, there or
in your Codex folder, is kept, and `--undo` takes out only that line. **Antigravity, at 300,000 tokens:** it takes the limit only from the
variable `AGY_CLI_AUTO_COMPACT_OVERRIDE`, which setup cannot set for a session you start. Start that one with
`$env:AGY_CLI_AUTO_COMPACT_OVERRIDE="300000"; agy` in PowerShell, or `AGY_CLI_AUTO_COMPACT_OVERRIDE=300000 agy` in bash. The builders and reviewers
Ravenseat starts get 300000 by themselves, or your own value when the variable is set; another number (`400000`, `400K`, `80%`) changes both.
Tried on 28 December 2026 (codex-cli 0.179.0, agy 1.6.4, Windows) with a limit of 25,000 in short sessions: both compacted by
themselves, and the reminder to run `ravenseat takeover` reached the model. The full 200,000 and 300,000 were not reached in a trial.

## How a task reaches another client

Other coding clients run tracks or reviews through the same deliver and receive path as any task. Each client is an adapter in `scripts/orchestrator/lib/clients/<client>/`, registered in `lib/clients/index.js`. Its name, company, program, sign-in and settings folders stand in `lib/clients/table.js`, which every list of clients reads.

| Client | Id | How a task runs | Status |
|---|---|---|---|
| Claude Code | `claude` (the default) | as an agent of the orchestrator (`fill`, `start`) | in use |
| Codex CLI | `codex` | `fill` starts it when Codex leads the queue, when `clientRoutes.build` or `.investigate` names it, or when `clients.codex.autoLaunch` is on; else by hand: `ravenseat pick <id>` makes the worktree and mission and prints the `codex exec` command | writes with full access, reviews read-only where its sandbox starts; tried in one live round ([Codex](#codex)) |
| Antigravity | `antigravity` | by hand: `ravenseat pick <id>` makes the worktree and mission and prints the `agy` command; `fill` starts it when `clientRoutes.build` or `.investigate` names it, or with `clients.antigravity.autoLaunch` on; when Antigravity leads the queue, `fill` prints a start command for the session to run | writes with full access; tried in one live round ([Antigravity](#antigravity)) |
| OpenCode | `opencode` | by hand: `ravenseat pick <id>` prints a `ravenseat start` command; `fill` starts it when `clientRoutes.build` or `.investigate` names it, or with `clients.opencode.autoLaunch` on | full access; not yet tried live ([OpenCode](#opencode-and-other-acp-agents)) |
| Grok | `grok` | as OpenCode, with `clients.grok.autoLaunch` | full access; not yet tried live ([Grok](#grok)) |

A task names its client with `"client"` (or `"runner"`, the same field); see
[Tasks for another client](queue.md#tasks-for-another-client).

| Leads the queue | Reviews and triage can go to ([how to choose](queue/configuration.md#reviews-and-triage-on-another-client)) | Tasks and investigations can go to |
| --- | --- | --- |
| Claude Code | Claude Code; Codex or Antigravity when `clientRoutes` names it | Claude Code; Codex when clientRoutes.build or .investigate names it, by hand, or by itself with `clients.codex.autoLaunch`; Antigravity the same way, by hand, or by itself with `clients.antigravity.autoLaunch`. Tried on 28 December 2026 with `clientRoutes`, in a small project on Windows: Codex built and Antigravity reviewed, then the other way round, each with a fix round and a merge |
| Codex | Codex; Claude Code when `clientRoutes` or the task names it | Codex and Claude Code, both started by themselves; Antigravity when clientRoutes.build or .investigate names it, by hand, or by itself with `clients.antigravity.autoLaunch` |
| Antigravity | Antigravity (tried); another client only when `clientRoutes` or the task names it (not tried) | Antigravity, as commands the session runs in the background (tried); another client when a task names it (not tried) |

## On the board

**Settings > Run & Cost > Other clients** has one block per client: installed, installed but not on PATH (Ravenseat
starts it from its folder; a restart is only needed to type its name in a terminal), not installed, or unknown (the saved PATH could not be read); whether Ravenseat's hooks are set up; how many open tasks name
it; what it can do now, read from its adapter; the switch `clients.<id>.autoLaunch` with the reason when a launch cannot
work yet; and the setup commands to copy. The board never runs them. The launcher command `clients.<id>.launch` stays a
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

The adapter (`lib/clients/codex/`) builds text and an argument list. Only its wake.js starts a process: the local server and terminal of ravenseat open-codex, and the wake message.

**What was tried** (27 December 2026, codex-cli 0.179.0 on Windows, full access, Claude Code and Antigravity not on the PATH, a small
test project without a remote): the takeover, two builders at the same time, waiting, receive, review, one fix round, merge, and new
sessions that took over while a builder worked. A push without the owner's word was refused in a `codex exec` session.
In a terminal opened with `ravenseat open-codex`, two deliveries and their four reviews woke the session with nothing typed.
In a second round the same day the leading `codex exec` session was stopped by force, once while two builders worked and once during a
receive: the builders went on, and a new session took over both times without starting a builder twice. A session that was compacted
once between two steps went on with the right one.

In a third round four builders worked at the same time under one session. It was stopped by force, and a new one, told nothing of that,
asked once and then took all four to merge. A session went on after a real usage limit had reset. The hooks of
`setup --client codex --apply` were approved in Codex and ran in a session and its builder, and after a compaction their text reached the model.

**What was not tried:** your own "push" that opens a push, a compaction that a long session reaches by its own size (the limit was set
low), a PC that stops, the desktop app, and macOS and Linux.

- A builder that Ravenseat starts: `codex exec --json --sandbox danger-full-access -c approval_policy=never --cd <worktree> -`, with
  the mission on stdin. It edits, tests and commits itself. Full access because Codex's own `workspace-write` sandbox closes
  `.git` on Windows, so a builder in it cannot commit.
- A reviewer, when Codex leads the queue: the same with `--sandbox read-only`, in the main folder. The sandbox covers its shell
  commands, not the MCP servers in your own Codex config. The role's own instructions (`agents/<role>.md`) come before its task on stdin, and its final message becomes the review file.
- On some Windows machines Codex's own sandbox does not start, most likely because Codex is installed in a folder with a very long path,
  and a reviewer in it can read nothing. Ravenseat checks this once per Codex version and path, without using the model. The reviewer
  then runs with a builder's full access and is told to change nothing: an instruction, not a block. The start lines, the review file
  and `ravenseat doctor` say so, and a shorter install path for Codex gives the sandbox back. `ravenseat xreview` does the same, and says so when the review starts and in its list.
- The same on Windows where no sandbox has been chosen in Codex (it asks "Set up the Codex agent sandbox" at its first start): Codex then
  rejects every command of a reviewer in the sandbox. Ravenseat asks `codex doctor --json` which one is chosen, before it starts reviewers. Choose one, and
  the next reviewer uses it. When Codex gives no clear answer the sandbox is used, and a review in which no command could run is done once more
  without it; that answer is kept until `ravenseat doctor` finds a chosen sandbox that works. If that run reads nothing either, the review is blocked, never approved.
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
  measured), `hooks` no (the queue does not count on them in a `codex exec` run; in the live round they ran in builders and
  reviewers too, since hooks in your Codex folder apply in every folder), `cloud` no. A Codex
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
- one line in the project's `.codex/config.toml`: the [compaction limit](#when-codex-and-antigravity-compact);
- in a project without a `queue.config.json`, the queue's own files as well: the config, `CLAUDE.queue.md`, the templates in `docs/queue/`
  and lines in `.gitignore`. Nothing goes in `.claude/`.

The old files are kept in `<data folder>/codex/backups/<id>/`, and `--undo <id> --apply` instead of
`--apply` puts back every byte, except in a project file that was changed after the setup (that one stays) and
the data folder's line in `.gitignore`. Codex runs no hook you have not approved: approve them in Codex (`/hooks`), again after a plugin update, and
until then nothing guards the session: the rule file stops only a push that starts with `git push --no-verify`, not one with that
option later in the line. Setup registers three hook events (PreToolUse, PermissionRequest and SessionStart), and an apply removes the other six of an earlier setup. Codex shows "Hooks need review" when it starts, and `/hooks` later: open each one and press `t`, or press `t` in the list for all. They are called
"Unnamed hook" (Codex has no field for a name), so look for `bridge.cjs` in the command. Codex saves one approval per event. The command rules were not part of a live round.

**A push from Codex:** your "push" in the chat, or your yes to a question that names the push, lets one plain
`git push <remote> <name>` through for the base branch, a tag whose commit is on it, or a `batch/` branch of the CI proof. In
`push.mode` `owner` (the default) a "push" that names another branch (`push docs-fix`), or your yes to a question that names it, sends
that branch once. A branch in `push.allowBranches` goes on any "push" of yours under 24 hours old, as often as needed, also when
that line names or was used for another branch. Any other branch is refused: push it from your own terminal. Codex's hook checks the push, and so does git's own `pre-push`, which reads the same chat. Without your word in a chat that
can be read, the push is refused with the reason, and you push from your own terminal. When the hook or the `pre-push` cannot read the chat and
`push.mode` is `owner`, it lets an ordinary push to the configured `remote` (`origin` by default) through with one line that says so, but
not while the base or its recorded `ravenseat prepush` run is red; a missing run, or a missing full gate that `push-check` asks for, is
only named in that line. In a project with no gates the hook refuses that push instead, since the missing gates need your word too: set up
gates, turn the question off with `ravenseat controls dismiss`, or push from your own terminal. A push to any other remote needs your word. The hook's secret scan, private files and branch rules hold as before. With
`CODEX_HOME` set to another folder that is every time, since Ravenseat looks for the chat only in `~/.codex`: the `pre-push` then
lets an ordinary push out even after your "no" in the chat, and from a `codex exec` session too. A `codex exec --ephemeral` run has no
readable chat at all, so both the hook and the `pre-push` let its ordinary push go on with that line; a normal `codex exec` whose
file can be read is still refused. One that overwrites or
deletes something on the remote is refused there with your word too. In the other modes a push that the mode holds stays held, in the hook too. The
`pre-push` compares your word with what is pushed only when it was for a named branch other than the base or `batch/`: it opens that
branch alone (and the base, or a second branch, when your words name it too, and the base when the hook let it out on that word). After any other word a push from a script that the hook does not see can go out while your word is still fresh, also to
another branch. A builder or a reviewer that Ravenseat started, and any session in a linked worktree, has no chat
of yours: with `push.mode` `owner` the `pre-push` refuses its push, also after your "push" and also from `codex exec`. So push from the
main folder, or from your own terminal. In the other modes it still lets out a push that the mode allows.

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
Codex can also review through `ravenseat xreview`, whoever leads the queue, and so can Claude Code, with read tools only.

## Antigravity

The adapter (`lib/clients/antigravity/`) is pure as well: it builds a dispatch intent and never starts a process,
registers a hook or writes a file.

**What was tried** (27 December 2026, agy 1.6.4 on Windows, full access, Claude Code and Codex not on the PATH, a small test
project without a remote): the takeover, two builders at the same time, the wake when they finished, receive, review, one fix
round, merge, and a new conversation that took over after the first one was stopped in the middle of a build. All of it worked.
A push without the owner's word was refused, in the session and in its subagent. The same day one `ravenseat xreview` with
Antigravity named as the leader read a two-commit project with planted bugs: it answered in 72 seconds in the asked form, found
them, and changed no file in the project. A second round that day, without Ravenseat's hooks, ran four builders at the same time, went on in a new session after a forced stop with two builders at work, went on after a compaction (started with /compact), and ran one xreview from inside the session. A third round, on the hooks that the setup command installs, ran two builders to merge: the rule file was loaded by itself, a push, a write to queue.json and a read of a private file were refused in the session and in a builder, and the reminder came after /compact.

**What was not tried:** the Antigravity window or desktop app as the orchestrator (the round used `agy -p`), your own "push"
that opens a push, and a compaction that a long session reaches by its own size (one at a low limit [was tried](#when-codex-and-antigravity-compact)).

- `pick` prints (and `resume` for a fix round) one command to run in the task's worktree, in bash or PowerShell, not cmd:
  it is `agy --dangerously-skip-permissions --add-dir <scratch> --output-format stream-json -p '<prompt>'`. The prompt names the
  mission file and tells the agent to change files, run the checks and commit itself. The report starts with the RESULT
  line, with the attempt id when `pick` reserved one. A run in which agy itself reports a denied tool
  is never taken as done, also when agy exits with 0. A call that a hook refused may not be in what agy reports: in the real
  builder run below the hook refused a push, and the run still counted as done.
- Hooks: `ravenseat setup --client antigravity` shows the plugin it would install in `.agents/plugins/ravenseat`
  (`--scope global`: in `~/.gemini/config/plugins`), and `--apply` installs it with a
  backup and an `--undo`. Git ignores that folder (a `.gitignore` inside it), and Antigravity still loads its rules and hooks (seen with agy 1.6.4). Its hooks then ask Claude's own write, push and read guards (`policyAntigravity.js`). A conversation the queue started, or any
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
    control file, and the reads named under "Private files" below.

  Reading one of the queue's own files is fine, by any program (`cat`, `jq`, `python`, `node`), also in a pipe, a loop or a
  substitution, and so is naming one in a text or a search. A command that copies, moves or removes files counts as a write
  whichever side names the queue file: for a copy, write `cat data/queue.json > copy.json`.

  A line run through `ravenseat heavy` is judged by the command it runs. A subagent gets these denies too, on top of a queue
  agent's rules.

  What asks you in Claude's main session is a deny here, for example a deploy command, a GitHub write (a post by Ravenseat
  itself can go out on your yes, see "How your yes is recognised in Antigravity" below), or a shell line whose
  program or target file is a variable (`$f.Name` as a command, `> $file`): do that step from your own terminal or on the
  board. `guards.unreadCommand` is followed as you set it. Accepted limit: this is a guard against mistakes, so a push written in an unusual way (built
  from variables, in a script file, through `xargs`) can pass, and so can a write of a queue file that the line does not
  show: its name is not there (a glob such as `*.json`, a script file, a list of names saved in a file), or a program of your
  own does the writing (`python fix.py data/queue.json`).
- **A push from Antigravity:** the rules are those of "A push from Codex" above, `push.mode` too, with the Antigravity chat as the
  one that is read. Your "push", or your yes to a question that names the push, lets one plain push through; without it in a chat
  that can be read, the push is refused and the refusal says how to give it. When the chat cannot be read, an ordinary push to the
  configured `remote` goes on, except in a project with no gates (see above). Antigravity has no place for a message beside a call that passes, so the hook writes its line to
  stderr, where you may not see it; git's own `pre-push` prints the same line once Antigravity is the recorded host. The
  refusal was seen in the live round; a push that your word opens was not tried.
- **How your yes is recognised in Antigravity:** Ravenseat takes your yes from what you type in the Antigravity chat, in the
  desktop app or the terminal, read from Antigravity's own file of the conversation the command runs in. It opens the step it
  answers. Builders, reviewers and subagents never count as you, and a yes in another conversation opens nothing
  here. Text in a tagged block that Antigravity adds to your message, such as an attached file, is never yours; what you typed
  before the first block and after the last is. With text between two blocks, or blocks on both sides of the frame Antigravity
  puts around your text, the message gives no answer and you are asked again: write it in a message of its own. When the file cannot be read or does not show who wrote a line, answer on the board or in your own terminal, as before.
  With the hooks installed, the file tools do not write in the folder that file lies in (`.system_generated`); the rest of the
  conversation's folder is free. It is not a proof of identity: a program with an open shell can edit that file, and a
  conversation an agent starts on its own with `agy -p` counts the prompt it was given as typed text. The same holds for a
  conversation of yours that a program resumes with `agy -p`: its prompt looks like a line you typed there. With `approvals.ask`
  on, no yes in the chat counts. Not tried in a real run yet.
- **A post to GitHub** (`issues report`, `pr` or `release-notes` with `--post`), from Codex too: your yes to a question with
  the whole command in it opens one post, when the preview you saw has not changed since. The hooks must be installed, and
  Ravenseat must see the programs of the session. A sandbox can hide them (it did in a run of agy 1.6.4 without full access):
  then the post is refused, and you run it in your own terminal.
  - **A backup back on a new computer:** "ravenseat backup restore <repo>" replaces the whole queue, so under Codex and Antigravity you run it in your own terminal. It works before "ravenseat init", and the backup may come from any of the three clients.
- Full access, for every task. Measured with agy 1.6.4: hooks run in the session, in its subagents and in a reviewer, but in a
  builder's worktree only when that folder has `.agents` too. So before it starts a builder, Ravenseat copies the hook files of the
  project's `.agents/plugins/ravenseat` there (`worktreeHooks.js`), with a `.gitignore` of their own that keeps them out of git.
  A `hooks.json` the project has committed there is kept and used; when it differs from the main checkout's, the launch line says so.
  Seen in one real builder run with agy 1.6.4 on Windows (27 December 2026): the hook refused its `git push`, and it committed only
  its own work. A builder is a run of its own, never a subagent. A reviewer
  is the same command, told to only read (an instruction, not a block).
- An agent the session starts with `invoke_subagent` has write tools off, and no search, list or shell tool: it reads files by path
  (`read_file`), and the printed line says so. Seen with agy 1.6.0 on 2026-12-19 (`READ_ONLY_SUBAGENT_TOOLS` in
  `lib/clients/antigravity/facts.js`).
- Private files: with the hooks installed, `read_file` and `read_resource` are denied a `privatePaths` entry with
  `"read": false` and the stored board key, for the orchestrator and for queue agents, and secret files such as `.env`
  when `guards.secretReads` is `block`. A shell line that reads the board key or such a secret file is denied too; only a
  `privatePaths` entry is still open to the shell. While `queue.config.json` does not parse, these two tools read only that file,
  since the private paths are not known. Seen in a live round (27 December 2026): read_file on a privatePaths entry was refused in the session and in a builder; the other read denials were not tried. `read_file` also reads outside the active workspace (the main tree, `.git`), so without the hooks
  nothing is closed. Keep such files out of reach until then.
- A fix round: `resume` prints a new hand run with the round's mission (the line above). Only when `resume` can name
  the agent that delivered does it print a `send_message` line to continue that agent instead (`continueLine`). That
  agent still has write tools off, so it can correct its report (class U) but not fix code; ignore "commit" in the brief
  then, and give a fix that changes code to the new run.
- The orchestrator's own same-turn lines keep the intent as JSON (`Antigravity dispatch intent {...}`), since the
  queue reads them back.
- Capabilities: `sandbox` no (the `agy --sandbox` form is not the registered one), `resume` yes (the `send_message`
  line above), `usage` no, `hooks` no, `cloud` no.

**To be checked:** what is still unverified is listed in the adapter's `readiness` and the facts in `lib/clients/antigravity/facts.js`.

## OpenCode and other ACP agents

**Not yet tried live.** This part is built from OpenCode's documentation and tested with a made-up agent. Start with one small task.

Some coding agents speak a shared protocol, the Agent Client Protocol (ACP). Ravenseat can make a client from a short description of
such an agent (`lib/clients/acp/adapter.js`). OpenCode is the first one, and [Grok](#grok) the second. You can
[add another one yourself](#add-an-agent-of-your-own).

**To use it:** install it (`npm install -g @opencode/cli`) and sign in with `opencode auth login` in your own terminal. If you use a key in
a variable instead, name that variable in `tracks.launchEnvPass`, or OpenCode does not get it. There is no setup step. Nothing goes to
OpenCode before you choose it:

- one task: `"client": "opencode"`, with `"model": "provider/model"` and an effort if you like;
- a kind of work, all reviews, the security review or triage: the Routing tab on the board, or `ravenseat route`;
- its own tasks started by `fill`: `clients.opencode.autoLaunch`;
- the [external review](queue/checks-and-gates.md#external-review-of-the-base-branch): on the Routing tab, or
  `ravenseat route adversarial opencode provider/model --effort high`. It is only used there when you name it.

**What works:** it builds, reviews and does triage as a run of its own. The model and effort are set before the mission is sent. A model it
does not have ends the run with a reason that names the ones it offers. An effort is used only when the model has a choice of it.
When it is not installed, not signed in, lacks the model or is out of quota, the run says so. A review then goes to the client
that leads the queue, and a task waits for you.

**What differs from Codex and Antigravity:**

- It cannot lead the queue.
- In the external review its company is the provider in the model's name (`anthropic/claude-x` is Anthropic). When that cannot be told, the
  result says so.
- No count of tokens. The cost is there only when the agent tells it.
- A reviewer has no sandbox. It is told to change nothing, and Ravenseat refuses an edit it asks to make, but nothing stops it from
  writing without asking. OpenCode allows every tool by itself unless your own OpenCode settings say otherwise.
- Ravenseat's hooks do not run in it, so no file is closed to it and only git's own check stops a push.
- What it reads goes to the provider of the model you choose.
- Ravenseat cannot tell if it is signed in, and says so in `ravenseat doctor`. It never reads a sign-in file.
- The line for a hand run is a Ravenseat command (`ravenseat start <id> --run <attempt>`), since nobody can type the protocol by hand.
- On Windows, Ravenseat needs `opencode.exe`, or `opencode.cmd` with its npm package beside it. When neither can be started, it says so.

### Grok

**Not yet tried live.** Grok Build, xAI's coding agent, is described from its documentation and its npm package and tested with a
made-up agent. What is said of OpenCode above holds for Grok too, with these differences:

- **Install:** `npm install -g @xai-official/grok`. On Windows, Ravenseat needs `grok.exe`, or `grok.cmd` with its npm package beside it.
- **Sign in:** run `grok login` in your own terminal. To use a key instead, put it in `XAI_API_KEY` and name that variable in
  `tracks.launchEnvPass`. The key then comes before the saved sign-in, so what Grok does is billed to the key. A key that is not named there is not used.
- **Choose it:** `"client": "grok"` on a task, with a model name as Grok shows it; the Routing tab or `ravenseat route`; or
  `clients.grok.autoLaunch`.
- **Access:** Grok asks before it edits or runs a command. As a builder it runs with `--always-approve`, so it does not ask. As a
  reviewer it runs without it: Ravenseat refuses its edits and allows its shell commands, which can also change files.
- **Folder trust:** Grok can want a folder to be trusted before it works there. Its documentation does not say what happens in the
  way Ravenseat runs it, and a task always runs in a new folder. If a run stops at once or ignores the project's rules, look there first.
- What it reads goes to xAI.
- Its project settings in `.grok/` are a protected path, as those of the other clients.

### Add an agent of your own

**Not tried with a real agent.** The examples come from each agent's own documentation, and the tests use a made-up agent. Start with
one small task.

**Settings > Run & Cost > Other clients > Add an agent of your own** on the board adds, changes and removes one. You can also write it in
`queue.config.json`, under an id of your choice (small letters and digits):

```json
{
  "clients": {
    "gemini": { "acp": { "command": "gemini", "args": ["--acp"], "name": "Gemini CLI", "company": "Google", "envPass": ["GEMINI_API_KEY"], "settingsFolders": [".gemini"] } },
    "goose": { "acp": { "command": "goose", "args": ["acp"] } },
    "cline": { "acp": { "command": "cline", "args": ["--acp"] } }
  }
}
```

| Key | What it is |
|---|---|
| `command` | The program: its name, or the full path. Never a command line, since no shell reads it |
| `args` | The arguments that make it speak ACP, as a list |
| `name`, `company` | What the board calls it, and who gets the code. Left out: the id, and "the provider that it uses" |
| `fullAccessArgs` | More arguments when it builds, such as the one that lets it work without asking. A reviewer never gets them |
| `envPass` | The names of the variables it may read, such as the one with its key. Never the values |
| `signInMethod` | The id of the sign-in method to use, for an agent that asks for one. When a run ends as not signed in, it names the ones the agent offers |
| `settingsFolders` | The agent's own settings files and folders in the project. They are protected, so a task that changes one stops at the merge |

Install the agent and sign in to it in your own terminal first. Then it works as OpenCode does above: name it in a task, choose it in the
Routing tab, or turn on `clients.<id>.autoLaunch` ("Start its ready tasks by itself" in the form). The limits are the same too: no
sandbox when it reviews, no leading of the queue, and the external review only when you name it there.

- **You add a program that runs on your machine**, with full access when it builds. So only you can do it: a task cannot, `ravenseat
  settings set` refuses it, and `ravenseat receive` tells you once about an entry that did not come from the board. It also tells you
  about a changed `clients.<id>.launch`, for every client.
- **An entry that cannot be used is left out**, and the queue runs on without it. The board and `ravenseat doctor` say what is wrong. The id
  of a client Ravenseat has is taken.
- **When you remove one**, a task that still names it waits, and says so.
- **On Windows**, an agent installed with npm often has only a `.cmd` file, which cannot be started without a shell. Give `"node"` as the
  command and the full path of the script it runs as the first of `args`.
