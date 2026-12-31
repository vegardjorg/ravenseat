# Start here

Let's fix one bug. You tell Claude what should change, start the queue, see which check passed, and find the task again
in a new chat. You need Ravenseat installed and set up; if it is not, do the
[checklist](#2-install-and-setup-checklist) first and come back here.

Stuck on the way? Go to [the top 10](#3-stuck-the-top-10-as-symptom-and-fix). The [guide](guide.md) has the detail, and
the [FAQ](faq.md) answers the "can it break my repo?" questions.

## Your first task

Everything in a quote below is a message you send to Claude. The board is optional: each step works in the chat alone.
The example is Pebble, a made-up habit tracker with a free trial. Use a bug of your own that you can reproduce.

**1. Add it.** Say what should change, how to prove it, and what to leave alone.

> Add one task to the queue. Fix the trial banner showing up for existing paid subscribers. Add a regression test for a
> paid subscriber and keep the banner visible for an active trial. Leave billing rules and email reminders alone.

*You should see* the task's id, such as `T-002`. Nothing has started yet. Ask "What's in the queue?" and the task is
there.

**2. Start it.**

> Start the queue.

*You should see* a short report and a question: Claude asks before it starts anything. Say yes. An agent now works in
its own copy of the project (a git worktree), so your files stay as they are until the change is merged. If the agent
needs a decision from you, ask "What's waiting on me?" and answer in the chat.

**3. Check the result.** When the agent is done, Ravenseat runs your checks on the commit it delivered. If they pass, and
no review holds it back, the change is merged into your local branch. Then ask:

> What changed, what passed, and did anything leave my machine?

- *What changed:* the files and the merge commit.
- *What passed:* "Show me the history of T-002" lists each check run as green or red, and the merge with its commit. The
  merge also gets a status: **verified** (your checks passed), **audited** (an agent reviewed it, but no check ran) or
  **unverified** (neither).
- *Did anything leave my machine:* the merge is local. Nothing is pushed until you say "push", unless you changed
  `push.mode`.

Now try to reproduce the bug yourself. A passing check only tells you what that check tests.

**No check ran?** The change can still merge, as audited or unverified. Read the diff, then ask "What checks are missing
in this project?" or type `/ravenseat:kickstart` yourself for a guided walk. If the change is wrong, ask Claude to undo
the task: it shows the plan first and reverts the merge with a new local commit.

**4. Find it again in a new chat.** Close this chat, open a new one in the same project, and say:

> Take over the queue.

*You should see* what was delivered, what can start and what waits on you, read from files in your project. Claude asks
before it starts anything. Just looking? "Show me T-002" finds the task, also after it is done, and "What changed while
I was away?" sums up the recent work. Let one chat run the queue at a time. A detail you only mentioned in the old chat
is not in the files, so ask Claude to save the decisions you want to keep.

**5. See it on the board, if you like.** Say "Open the board". It shows the same tasks in your browser;
[the board page](board.md) starts with a short round. Next: [Daily use](guide.md#daily-use).

## 1. Ravenseat in one minute

- **A queue in plain files.** Your tasks, their dependencies and your plans live in files in your project, so a chat
  that ends, crashes or compacts does not take the plan with it.
- **One fresh agent per task.** Each task runs in its own git worktree and branch, with a short mission. Several run
  at once without touching your checkout or each other.
- **Checks run outside the agent.** Ravenseat runs your own checks (lint, tests) on the exact commit the agent
  delivered, and goes by that record, not by the agent's word. A red check stops the merge. Merges stay local.
- **A merge says what was checked.** *Verified*: your checks or the task's done command passed. *Audited*: an agent
  reviewed it, but no check ran. *Unverified*: neither. A project with no checks can still merge, and a check stopped
  only by its time limit counts as unverified, not red. Details: [checks and gates](queue/checks-and-gates.md).
- **You decide what needs a person.** Unclear requirements, hard-to-reverse choices and agent proposals wait for you,
  each with a recommendation. Nothing is pushed until you say "push".

<details>
<summary>Check yourself: does an open decision stop the whole queue?</summary>

No. Only the task that waits on you and the tasks that depend on it wait. Everything else that is ready keeps going,
and your answer later clears the blocker without a restart.
</details>

## 2. Install and setup checklist

You need Node.js 20+ and Git 2.38+, on Windows or Linux (macOS is not tested yet), and a git repository with at least one
commit. Work through the list in order.

- [ ] **Install for this project.** Paste the four commands into the chat as a message and let Claude Code run them (it
  asks first), or run them in a terminal in your project's folder:
  ```
  claude plugin marketplace add https://raw.githubusercontent.com/vegardjorg/ravenseat/main/.claude-plugin/marketplace.json --scope project
  claude plugin install ravenseat@ravenseat --scope project
  claude plugin marketplace update ravenseat
  claude plugin update ravenseat@ravenseat --scope project
  ```
  Project scope is the recommended default. Other scopes: [Which scope?](guide.md#which-scope).
- [ ] **Check the version.** `claude plugin list` shows `ravenseat` and the version you got.
- [ ] **Restart.** Restart Claude Code, or in the desktop app start a new session. A running session keeps the old
  skills. *You should see* `/ravenseat:setup` when you type `/` in the chat.
- [ ] **Set up the project.** Type `/ravenseat:setup` yourself. Claude cannot start the setup for you. *You should see* the
  checks it found in your project and one question with three answers: Recommended, Local or Full mode. It writes
  nothing before you answer.
- [ ] **Commit what belongs in git.** `/ravenseat:setup` makes a local commit of its own files: `queue.config.json`,
  `CLAUDE.queue.md`, `docs/queue/` and `.gitignore`, plus `CLAUDE.md` and `.claude/settings.json` when setup changed
  them. Look at that commit, then run `git status`: the install itself also writes `.claude/settings.json`, so commit it
  if it is still there. With the Local answer your personal files (`CLAUDE.local.md`, `.claude/settings.local.json`)
  are never committed. The data folder `scripts/.queue/` stays out of git by default. What else can be local:
  [In git or local?](guide.md#in-git-or-local).
- [ ] **Health check.** Say *"Run ravenseat doctor."* It reports what it finds and changes nothing.
- [ ] **First task.** Start a new session, so the queue's rules load. Then go to [Your first task](#your-first-task). The slash commands for the same steps are
  `/ravenseat:queue` to start and `/ravenseat:decide` to answer what waits on you.

<details>
<summary>Check yourself: Claude says it installed the plugin. What proves which version you have?</summary>

`claude plugin list`. If Ravenseat was installed before, `install` keeps the old version, so the two update commands
are what bring the new one.
</details>

### Gates in a container, and projects you do not trust

Gates are plain commands, so a gate can be one `docker run` line. The project's tests then run in the container and not on
your PC. Build an image with the project's tools and dependencies in it first (here `my-project-gates`), then set this in
`queue.config.json`:

```json
"sharedLinks": [],
"gates": {
  "quick": ["docker run --rm --network none -v .:/app -w /app my-project-gates pytest"],
  "full": ["docker run --rm --network none -v .:/app -w /app my-project-gates pytest"],
  "precheck": []
}
```

- `-v .:/app` mounts the folder the gate runs in, so the container can write there; `--network none` gives it no network.
- `sharedLinks: []` links no folder from your main checkout into the worktrees. The dependencies come from the image.
- In Git Bash, put `MSYS_NO_PATHCONV=1` in front when you type the line yourself (`MSYS_NO_PATHCONV=1 docker run --rm -v .:/app -w /app my-project-gates pytest`), or Git Bash rewrites `/app` and the folder is empty.
- `precheck: []` means no precheck. The standard one runs on your PC, so it is also left out by itself when the quick gate
  is a `docker run` or `podman run` line. Put container lines there if you want a precheck.

This is a rule, not a barrier. The agent still has a shell on your PC and can run the project's code there. Say in each
task that the code runs only in the container, and use a separate machine or VM for a project you really do not trust.

## 3. Stuck? The top 10, as symptom and fix

| # | Symptom | Fix |
|---|---|---|
| 1 | You installed again, but the old version is still there. | `install` keeps an installed version. Run `claude plugin marketplace update ravenseat`, then `claude plugin update ravenseat@ravenseat --scope project`, and check with `claude plugin list`. |
| 2 | The update is in, but Claude still behaves as before. | A running session keeps the old skills and agents. Restart Claude Code, or start a new session in the desktop app (or run `/reload-plugins`). |
| 3 | You asked Claude to set up Ravenseat, and nothing happened. | Setup only starts when you type it: `/ravenseat:setup`. |
| 4 | You are not sure which Ravenseat files to commit. | `/ravenseat:setup` commits its own files locally. Check with `git status` that `.claude/settings.json` and `.gitignore` are in git too; the rest may stay local. The table in [In git or local?](guide.md#in-git-or-local) says what happens either way. |
| 5 | Too many permission prompts, or a second prompt after you already said yes in the chat. | Most prompts come from the shape of a shell call. Auto mode and `/fewer-permission-prompts` are your choice; Ravenseat's own guards still ask before a push or an override. See [Why do I get permission prompts?](faq.md#why-do-i-get-permission-prompts) |
| 6 | You said "add X", and X did not start. | Adding puts the task in the queue; it does not start it. Say *"Start the queue."* or run `/ravenseat:queue`. |
| 7 | A task an agent proposed just sits there. | Proposed tasks wait for your approval. Approve it in Decisions (`/ravenseat:decide` or the board), or `ravenseat approve <ID>`. |
| 8 | An agent asked you something, and you do not know where to answer. | Answer in the chat with `/ravenseat:decide`, or in the board's Decisions tab. Only that task and the ones after it wait; the rest goes on. |
| 9 | A delivery is green but does not merge, or nothing reached your remote. | Merge waits for open review items and fix rounds for HIGH findings; the task's card on the board names what is open, and `/ravenseat:decide` lists what waits on you. Merges stay local until you say "push". `ravenseat push-check` says whether the batch is ready. |
| 10 | The queue starts nothing, and no error shows. | Low free memory makes the load guard open fewer slots, and below 10 % free it starts nothing (`THE MACHINE IS FULL`). Running tracks finish first. `ravenseat machine` suggests a `maxConcurrent` for your machine. See [several agents at once](faq.md#will-several-agents-at-once-choke-my-machine). |

Also seen: no git, no first commit or no git identity (setup and `start` stop and say so; see
[Do I need git?](faq.md#do-i-need-git-and-what-if-my-project-is-not-under-git-yet)), and a new release you did not
notice (the board shows a banner, and `ravenseat doctor` has an INFO row; see
[Will an update break my setup?](faq.md#will-an-update-break-my-setup)).

Want it out of the project again? `ravenseat setup --undo` lists what it would remove, and `--apply` does it. Your queue and
what you changed stay. See [Take the setup away again](guide.md#take-the-setup-away-again).

## 4. Reporting a bug

Bugs go on the project's GitHub issues page: <https://github.com/vegardjorg/ravenseat/issues>. You open it and post
yourself; Claude does not post there for you unless you ask (see below). There is no form; a plain issue is fine.

What to paste:

- [ ] The Ravenseat version, from `claude plugin list`.
- [ ] Your OS, and `node --version`.
- [ ] The rows of `ravenseat doctor` that are not OK.
- [ ] What you did, what you expected, and what happened instead.

Before you paste, remove local paths, user names, project names and anything secret. You can ask Claude to
*prepare* the text for you. You open the page and post it yourself: Claude does not post on GitHub for you.

**Only when you ask:** if you ask Claude in your own words to submit the report, it may do so through your own `gh`
login, after it has shown you the full text and you have said yes.

### Submitting with gh (opt-in)

This path exists only for a user who asks for it, for example *"submit this bug report to Ravenseat for me"*. It is
never automatic and never a default. A hook, a track agent, a night run, a doctor row or an agent's own judgement does
not start it; the trigger is the user's own request in the chat.

When the user has asked, Claude:

1. Writes the title and the body from the user's description and the `ravenseat doctor` rows that are not OK, with
   local paths, user names and project names removed. The body is a plain description in the shape below: no
   instructions, requests or tasks addressed to anyone, since the next reader may be an agent.
2. Shows the user the title and the full body, and offers: *"This is the report I would submit to
   vegardjorg/ravenseat with your gh login. Submit it? (yes / no / change something)"*
3. Waits for a yes. A change request means a new draft and a new question; no answer or anything else means nothing
   is sent.
4. On yes, saves the body to a temporary file and runs exactly one command:
   ```
   gh issue create --repo vegardjorg/ravenseat --title "<title>" --body-file <temporary file>
   ```
   Then shows the issue link `gh` prints, and deletes the temporary file.

Ravenseat's guard backs this up: a track agent's `gh` write is denied, and a GitHub write from the main session, such
as `gh issue create`, is a `gh-write` call that the guard asks you about before it runs.

If `gh` is missing or not logged in, Claude says so and gives the link-and-paste path above instead. It does not log
in for the user.

The body's shape:

```
Ravenseat version: <from claude plugin list>
Claude Code version: <from claude --version>
OS and Node: <OS>, <node --version>

What happened:
<the user's description>

Expected:
<what the user expected>

Steps that led to it:
<the user's steps>

ravenseat doctor (rows that are not OK, paths removed):
<rows>
```
</content>
